//! Frame screenshots: raw BGR0 capture helpers.

use super::*;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MpvRawFrame {
    pub width: usize,
    pub height: usize,
    pub stride: isize,
    pub format: String,
    pub data: Vec<u8>,
}

pub fn copy_bgr0_frame(
    data: &[u8],
    width: usize,
    height: usize,
    stride: isize,
) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 {
        return Err("screenshot-raw returned an empty frame".to_string());
    }
    if stride < 0 {
        return Err("screenshot-raw returned a negative stride".to_string());
    }
    let source_row_bytes = width
        .checked_mul(4)
        .ok_or_else(|| "screenshot-raw row size overflow".to_string())?;
    let output_row_bytes = width
        .checked_mul(3)
        .ok_or_else(|| "BGR0 image size overflow".to_string())?;
    let stride_abs = stride
        .checked_abs()
        .ok_or_else(|| "Invalid screenshot-raw stride".to_string())?
        as usize;
    if stride_abs < source_row_bytes {
        return Err(format!(
            "Stride {} is smaller than the BGR0 row size {}",
            stride, source_row_bytes
        ));
    }
    let required = if height == 1 {
        source_row_bytes
    } else {
        (height - 1)
            .checked_mul(stride_abs)
            .and_then(|value| value.checked_add(source_row_bytes))
            .ok_or_else(|| "screenshot-raw bounds overflow".to_string())?
    };
    if data.len() < required {
        return Err(format!(
            "screenshot-raw returned {} bytes; expected at least {}",
            data.len(),
            required
        ));
    }
    let capacity = output_row_bytes
        .checked_mul(height)
        .ok_or_else(|| "Owned BGR0 buffer size overflow".to_string())?;
    let mut result = Vec::new();
    result
        .try_reserve(capacity)
        .map_err(|_| "Failed to allocate the owned BGR0 buffer".to_string())?;
    for row in 0..height {
        let row_start = row
            .checked_mul(stride_abs)
            .ok_or_else(|| "screenshot-raw offset overflow".to_string())?;
        let row_end = row_start
            .checked_add(source_row_bytes)
            .ok_or_else(|| "screenshot-raw row end overflow".to_string())?;
        if row_end > data.len() {
            return Err("screenshot-raw row exceeds the data buffer".to_string());
        }
        for pixel in 0..width {
            let source = row_start + pixel * 4;
            result.push(data[source]);
            result.push(data[source + 1]);
            result.push(data[source + 2]);
        }
    }
    Ok(result)
}

impl MpvManager {
    pub(super) unsafe fn with_screenshot_node_bytes<F, R>(root: &MpvNode, consume: F) -> Result<R, String>
    where
        F: FnOnce(&[u8], usize, usize, isize) -> Result<R, String>,
    {
        let node = root;
        if node.format != MpvFormat::NodeMap {
            return Err("screenshot-raw did not return a node map".to_string());
        }
        let list_ptr = node.u.list;
        if list_ptr.is_null() {
            return Err("screenshot-raw returned an empty node map".to_string());
        }
        let list = &*list_ptr;
        if list.num < 0 || list.num > 1_000_000 || list.keys.is_null() || list.values.is_null() {
            return Err("Invalid screenshot-raw node map".to_string());
        }
        let mut width = None;
        let mut height = None;
        let mut stride = None;
        let mut format = None;
        let mut data = None;
        for index in 0..list.num as usize {
            let key_ptr = *list.keys.add(index);
            let value_ptr = &*list.values.add(index);
            if key_ptr.is_null() {
                return Err("Null key in the screenshot-raw node map".to_string());
            }
            let key = CStr::from_ptr(key_ptr).to_bytes();
            match key {
                b"w" => width = Self::node_integer(value_ptr),
                b"h" => height = Self::node_integer(value_ptr),
                b"stride" => stride = Self::node_integer(value_ptr),
                b"format" => format = Self::node_string(value_ptr),
                b"data" if value_ptr.format == MpvFormat::ByteArray => {
                    let byte_array = value_ptr.u.ba;
                    if byte_array.is_null() {
                        return Err("Null data in screenshot-raw".to_string());
                    }
                    data = Some(&*byte_array);
                }
                b"data" => return Err("screenshot-raw data is not a byte array".to_string()),
                _ => {}
            }
        }
        let width = width.ok_or_else(|| "screenshot-raw is missing the w field".to_string())?;
        let height = height.ok_or_else(|| "screenshot-raw is missing the h field".to_string())?;
        let stride = stride.ok_or_else(|| "screenshot-raw is missing the stride field".to_string())?;
        let format = format.ok_or_else(|| "screenshot-raw is missing the format field".to_string())?;
        if format != "bgr0" {
            return Err(format!(
                "Unsupported screenshot-raw format: {}",
                format
            ));
        }
        if width <= 0 || height <= 0 {
            return Err("screenshot-raw returned nonpositive dimensions".to_string());
        }
        if stride < 0 {
            return Err("screenshot-raw returned a negative stride".to_string());
        }
        if stride > isize::MAX as i64 {
            return Err("screenshot-raw stride exceeds the isize range".to_string());
        }
        let data = data.ok_or_else(|| "screenshot-raw is missing the data field".to_string())?;
        if data.data.is_null() {
            return Err("screenshot-raw data pointer is null".to_string());
        }
        if usize::BITS < 64 && (width > usize::MAX as i64 || height > usize::MAX as i64) {
            return Err("screenshot-raw size exceeds the usize range".to_string());
        }
        let width = width as usize;
        let height = height as usize;
        let stride = stride as isize;
        let row_bytes = width
            .checked_mul(4)
            .ok_or_else(|| "screenshot-raw row size overflow".to_string())?;
        let stride_abs = stride
            .checked_abs()
            .ok_or_else(|| "Invalid screenshot-raw stride".to_string())?
            as usize;
        if stride_abs < row_bytes {
            return Err("screenshot-raw stride is smaller than the row size".to_string());
        }
        let required = if height <= 1 {
            row_bytes
        } else {
            (height - 1)
                .checked_mul(stride_abs)
                .and_then(|value| value.checked_add(row_bytes))
                .ok_or_else(|| "screenshot-raw bounds overflow".to_string())?
        };
        if data.size < required || data.size > isize::MAX as usize {
            return Err("Invalid screenshot-raw data size".to_string());
        }
        let bytes = std::slice::from_raw_parts(data.data as *const u8, data.size);
        consume(bytes, width, height, stride)
    }

    pub(super) fn with_screenshot_raw<F, R>(&self, consume: F) -> Result<R, String>
    where
        F: FnOnce(&[u8], usize, usize, isize) -> Result<R, String>,
    {
        self.with_clean_frame(|handle| {
            let command = CString::new("screenshot-raw")
                .map_err(|error| format!("Failed to encode the screenshot-raw command: {}", error))?;
            let flags =
                CString::new("video").map_err(|error| format!("Failed to encode the screenshot video source: {}", error))?;
            let format =
                CString::new("bgr0").map_err(|error| format!("Failed to encode the screenshot pixel format: {}", error))?;
            let mut values = [
                MpvNode {
                    u: MpvNodeUnion {
                        string: command.as_ptr() as *mut c_char,
                    },
                    format: MpvFormat::String,
                },
                MpvNode {
                    u: MpvNodeUnion {
                        string: flags.as_ptr() as *mut c_char,
                    },
                    format: MpvFormat::String,
                },
                MpvNode {
                    u: MpvNodeUnion {
                        string: format.as_ptr() as *mut c_char,
                    },
                    format: MpvFormat::String,
                },
            ];
            let mut list = MpvNodeList {
                num: values.len() as c_int,
                values: values.as_mut_ptr(),
                keys: std::ptr::null_mut(),
            };
            let mut args = MpvNode {
                u: MpvNodeUnion { list: &mut list },
                format: MpvFormat::NodeArray,
            };
            unsafe {
                let mut result = std::mem::zeroed::<MpvNode>();
                let status = (self.api.command_node)(handle, &mut args, &mut result);
                if status < 0 {
                    return Err(format!(
                        "mpv screenshot-raw command failed: error {}",
                        status
                    ));
                }
                let guard = MpvNodeResultGuard {
                    api: &self.api,
                    node: &mut result,
                };
                let parsed = Self::with_screenshot_node_bytes(&result, consume);
                drop(guard);
                parsed
            }
        })
    }

    pub fn screenshot_raw(&self) -> Result<MpvRawFrame, String> {
        self.with_screenshot_raw(|bytes, width, height, stride| {
            let data = copy_bgr0_frame(bytes, width, height, stride)?;
            Ok(MpvRawFrame {
                width,
                height,
                stride,
                format: "bgr0".to_string(),
                data,
            })
        })
    }
}
