//! Native Windows OLE file drag-and-drop with true per-pixel alpha preview
//! (`CLR_NONE`), straight 32-bit DIB bitmap, centered cursor hotspot, and
//! deterministic RAII cleanup of OLE state, PIDLs, and GDI handles.

use super::drag_preview::DragPreview;
use super::shell::strip_windows_verbatim;
use std::ffi::c_void;
use std::iter::once;
use std::os::windows::ffi::OsStrExt;
use std::path::PathBuf;
use windows::core::{implement, HRESULT, PCWSTR};
use windows::Win32::Foundation::{
    BOOL, COLORREF, DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, POINT,
    RPC_E_CHANGED_MODE, SIZE, S_FALSE, S_OK,
};
use windows::Win32::Graphics::Gdi::{
    CreateDIBSection, DeleteObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP,
};
use windows::Win32::System::Com::{CoCreateInstance, IDataObject, CLSCTX_INPROC_SERVER};
use windows::Win32::System::Ole::{
    DoDragDrop, IDropSource, IDropSource_Impl, OleInitialize, OleUninitialize, DROPEFFECT,
    DROPEFFECT_COPY,
};
use windows::Win32::System::SystemServices::{MK_LBUTTON, MODIFIERKEYS_FLAGS};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    BHID_DataObject, CLSID_DragDropHelper, IDragSourceHelper, ILCreateFromPathW, ILFree,
    IShellItemArray, SHCreateShellItemArrayFromIDLists, SHDRAGIMAGE,
};

/// `CLR_NONE` tells `IDragSourceHelper::InitializeFromBitmap` to use the
/// bitmap's per-pixel alpha channel instead of color-keying black or white.
const CLR_NONE: COLORREF = COLORREF(0xFFFF_FFFF);

struct OleInitGuard {
    should_uninit: bool,
}

impl OleInitGuard {
    fn acquire() -> Result<Self, String> {
        // SAFETY: OleInitialize expects null pvReserved on an STA thread.
        let hr = unsafe { OleInitialize(None) };
        match hr {
            Ok(()) => Ok(Self { should_uninit: true }),
            Err(err) if err.code() == S_FALSE => Ok(Self { should_uninit: true }),
            Err(err) if err.code() == RPC_E_CHANGED_MODE => {
                Err("OLE drag unavailable: main thread is initialized in MTA mode".into())
            }
            Err(err) => Err(format!("OleInitialize failed: {err}")),
        }
    }
}

impl Drop for OleInitGuard {
    fn drop(&mut self) {
        if self.should_uninit {
            // SAFETY: Balanced strictly with a matching S_OK / S_FALSE OleInitialize on this thread.
            unsafe {
                OleUninitialize();
            }
        }
    }
}

struct PidlList(Vec<*mut ITEMIDLIST>);

impl PidlList {
    fn from_paths(paths: &[PathBuf]) -> Result<Self, String> {
        let mut pidls = Vec::with_capacity(paths.len());
        for path in paths {
            let clean = strip_windows_verbatim(path);
            let wide: Vec<u16> = std::ffi::OsStr::new(&clean)
                .encode_wide()
                .chain(once(0))
                .collect();
            // SAFETY: `wide` is NUL-terminated UTF-16 and lives for the entire call.
            let pidl = unsafe { ILCreateFromPathW(PCWSTR::from_raw(wide.as_ptr())) };
            if pidl.is_null() {
                // Ensure already-allocated PIDLs are freed via Drop before returning.
                drop(Self(pidls));
                return Err(format!("Failed to create shell ID list for {clean}"));
            }
            pidls.push(pidl);
        }
        Ok(Self(pidls))
    }

    fn as_const_slice(&self) -> Vec<*const ITEMIDLIST> {
        self.0.iter().map(|p| p.cast_const()).collect()
    }
}

impl Drop for PidlList {
    fn drop(&mut self) {
        for pidl in self.0.drain(..) {
            if !pidl.is_null() {
                // SAFETY: Each non-null pointer was allocated by ILCreateFromPathW and is freed once.
                unsafe {
                    ILFree(Some(pidl.cast_const()));
                }
            }
        }
    }
}

#[implement(IDropSource)]
struct DropSource;

#[allow(non_snake_case)]
impl IDropSource_Impl for DropSource {
    fn QueryContinueDrag(&self, fescapepressed: BOOL, grfkeystate: MODIFIERKEYS_FLAGS) -> HRESULT {
        if fescapepressed.as_bool() {
            DRAGDROP_S_CANCEL
        } else if (grfkeystate & MK_LBUTTON) == MODIFIERKEYS_FLAGS(0) {
            DRAGDROP_S_DROP
        } else {
            S_OK
        }
    }

    fn GiveFeedback(&self, _dweffect: DROPEFFECT) -> HRESULT {
        DRAGDROP_S_USEDEFAULTCURSORS
    }
}

fn create_straight_bgra_dib(preview: &DragPreview) -> Result<HBITMAP, String> {
    let expected = (preview.width as usize)
        .checked_mul(preview.height as usize)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| "Drag preview buffer overflow".to_string())?;
    if preview.bgra_straight.len() != expected {
        return Err("Drag preview buffer size mismatch".into());
    }

    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: preview.width as i32,
            // Negative height creates a top-down DIB matching our pixel buffer layout.
            biHeight: -(preview.height as i32),
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };

    let mut bits: *mut c_void = std::ptr::null_mut();
    // SAFETY: `info` is fully initialized with BI_RGB 32bpp top-down dimensions; `bits` receives a valid pointer on success.
    let hbitmap = unsafe { CreateDIBSection(None, &info, DIB_RGB_COLORS, &mut bits, None, 0) }
        .map_err(|e| format!("CreateDIBSection failed: {e}"))?;

    if hbitmap.is_invalid() || bits.is_null() {
        if !hbitmap.is_invalid() {
            // SAFETY: Unowned HBITMAP created by CreateDIBSection must be deleted on error.
            unsafe {
                let _ = DeleteObject(hbitmap);
            }
        }
        return Err("CreateDIBSection returned invalid bitmap".into());
    }

    // SAFETY: `bits` points to `preview.width * preview.height * 4` writable bytes allocated by GDI,
    // which does not overlap `preview.bgra_straight`.
    unsafe {
        std::ptr::copy_nonoverlapping(
            preview.bgra_straight.as_ptr(),
            bits.cast::<u8>(),
            expected,
        );
    }

    Ok(hbitmap)
}

/// Runs a modal OLE file copy drag-and-drop on the caller's STA UI main thread.
pub(crate) fn start_files_drag(paths: &[PathBuf], preview: &DragPreview) -> Result<(), String> {
    let _ole = OleInitGuard::acquire()?;
    let pidls = PidlList::from_paths(paths)?;
    let const_pidls = pidls.as_const_slice();

    // SAFETY: `const_pidls` points to valid ITEMIDLISTs kept alive by `pidls` for this call.
    let shell_items: IShellItemArray = unsafe { SHCreateShellItemArrayFromIDLists(&const_pidls) }
        .map_err(|e| format!("SHCreateShellItemArrayFromIDLists failed: {e}"))?;

    // SAFETY: Standard Shell binding to retrieve IDataObject for CF_HDROP / Shell IDList formats.
    let data_object: IDataObject = unsafe { shell_items.BindToHandler(None, &BHID_DataObject) }
        .map_err(|e| format!("BindToHandler(BHID_DataObject) failed: {e}"))?;

    let drop_source: IDropSource = DropSource.into();

    if let Ok(hbitmap) = create_straight_bgra_dib(preview) {
        let drag_image = SHDRAGIMAGE {
            sizeDragImage: SIZE {
                cx: preview.width as i32,
                cy: preview.height as i32,
            },
            ptOffset: POINT {
                x: preview.hotspot_x,
                y: preview.hotspot_y,
            },
            hbmpDragImage: hbitmap,
            crColorKey: CLR_NONE,
        };
        // SAFETY: Standard COM creation of Windows Shell DragDropHelper.
        let helper_res: windows::core::Result<IDragSourceHelper> =
            unsafe { CoCreateInstance(&CLSID_DragDropHelper, None, CLSCTX_INPROC_SERVER) };
        let attached = match helper_res {
            // SAFETY: On Ok(()), IDragSourceHelper takes ownership of `hbitmap`; on Err we free it below.
            Ok(helper) => unsafe { helper.InitializeFromBitmap(&drag_image, &data_object).is_ok() },
            Err(_) => false,
        };
        if !attached {
            // SAFETY: `InitializeFromBitmap` failed or helper creation failed, so caller still owns `hbitmap`.
            unsafe {
                let _ = DeleteObject(hbitmap);
            }
        }
    }

    let mut out_effect = DROPEFFECT::default();
    // SAFETY: Valid COM IDataObject and IDropSource on an OleInitialize'd STA thread.
    let _hr = unsafe { DoDragDrop(&data_object, &drop_source, DROPEFFECT_COPY, &mut out_effect) };
    Ok(())
}
