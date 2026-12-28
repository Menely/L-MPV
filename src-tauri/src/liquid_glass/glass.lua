local debug_traceback = debug.traceback
local math_abs = math.abs
local math_max = math.max
local math_min = math.min
local mp = require("mp")
local msg = require("mp.msg")
local string_format = string.format
local table_concat = table.concat
local tonumber = tonumber
local tostring = tostring
local type = type
local utils = require("mp.utils")
local xpcall = xpcall

---@class GlassSurfaceRect
---@field x number
---@field y number
---@field w number
---@field h number
---@field r number|nil
---@field a number|nil
---@field f number|nil
---@field dockedBottom boolean|nil

---@class GlassUpdateParams
---@field seq integer|nil
---@field dimensions table|nil
---@field surfaces GlassSurfaceRect[]|nil
---@field viewportW number|nil
---@field viewportH number|nil
---@field dpr number|nil
---@field blur number|nil
---@field topBlur table|nil
---@field tint table|nil
---@field refraction number|nil
---@field dispersion number|nil

---@class GlassStateSnapshot
---@field seq integer
---@field voSupported boolean
---@field shaderLoaded boolean
---@field shaderActive boolean
---@field warming boolean
---@field videoBounds number[]|nil
---@field reason string
---@field error string|nil

---@class GlassMaterial
---@field clear fun(seq: integer, reason: string, warming: boolean)
---@field update fun(params: GlassUpdateParams)
---@field shutdown fun()

local Glass = {}

local STATUS = "user-data/lmpv-liquid-glass"
local SUPPORTED = "user-data/lmpv-liquid-glass-supported"
local VIDEO_BOUNDS = "user-data/lmpv-liquid-glass-video-bounds"
local STATE_JSON = "user-data/lmpv-liquid-glass-state"
local MAX_SLOTS = 24
local REDRAW_OVERLAY_ID = 63

local function noop() end

---@type string[]
local SLOT_PREFIXES = {}
for idx = 1, MAX_SLOTS do
    SLOT_PREFIXES[idx] = "mzg_" .. tostring(idx - 1)
end

---@param path string
---@return string
local function normalize_shader_path(path)
    local normalized = path:gsub("\\", "/")
    normalized = normalized:gsub("^//%?/", "")
    normalized = normalized:gsub("/+", "/")
    return normalized:lower()
end

---@param directory string
---@return GlassMaterial
function Glass.new(directory)
    local shader = utils.join_path(directory, "floating_glass.glsl")
    local normalized_target = normalize_shader_path(shader)
    local loaded = false
    local shader_list_dirty = true
    local active = false
    local last_sig = nil
    local pending_sig = nil
    local pending_state = nil
    local last_bounds_str = nil
    local last_state_raw = nil
    local last_supported_prop = nil
    local attach_error = nil
    local opts_gen = 0
    local latest_seq = 0
    local redraw_toggle = false

    ---@type GlassMaterial
    local material = {}

    ---@param value boolean
    local function set_supported_prop(value)
        if last_supported_prop ~= value then
            last_supported_prop = value
            mp.set_property_native(SUPPORTED, value)
        end
    end

    ---@param bounds_str string
    local function set_video_bounds(bounds_str)
        if bounds_str ~= last_bounds_str then
            last_bounds_str = bounds_str
            mp.set_property_native(VIDEO_BOUNDS, bounds_str)
        end
    end

    ---@param snapshot GlassStateSnapshot
    local function publish_state(snapshot)
        local ok, encoded = xpcall(utils.format_json, debug_traceback, snapshot)
        if not ok or type(encoded) ~= "string" then
            msg.warn("Liquid Glass state serialization failed: " .. tostring(encoded))
            return
        end
        if encoded ~= last_state_raw then
            last_state_raw = encoded
            mp.set_property_native(STATE_JSON, encoded)
        end
    end

    ---@return boolean
    local function is_shader_in_mpv_list()
        local list = mp.get_property_native("glsl-shaders")
        if type(list) ~= "table" then
            return false
        end
        for i = 1, #list do
            local entry = list[i]
            if type(entry) == "string" and normalize_shader_path(entry) == normalized_target then
                return true
            end
        end
        return false
    end

    ---@return boolean
    local function ensure_shader_attached()
        if not shader_list_dirty and loaded then
            return true
        end
        shader_list_dirty = false
        if is_shader_in_mpv_list() then
            loaded = true
            attach_error = nil
            return true
        end
        loaded = false
        local ok, _, cmd_err = xpcall(
            mp.command_native,
            debug_traceback,
            { "change-list", "glsl-shaders", "append", shader }
        )
        if not ok then
            attach_error = "change-list glsl-shaders threw error"
            msg.warn("Liquid Glass shader attach threw error")
            return false
        end
        if cmd_err ~= nil then
            attach_error = tostring(cmd_err)
            msg.warn("Liquid Glass shader attach failed: " .. attach_error)
            return false
        end
        if not is_shader_in_mpv_list() then
            attach_error = "shader missing from glsl-shaders after append"
            msg.warn("Liquid Glass shader missing from glsl-shaders after append")
            return false
        end
        loaded = true
        attach_error = nil
        return true
    end

    mp.observe_property("glsl-shaders", "native", function()
        shader_list_dirty = true
    end)

    -- Invisible 0-pixel ASS call wakes vo=gpu-next immediately after updating glsl-shader-opts,
    -- without waiting for the next 24fps PTS frame during rapid preview moves and animations.
    local function nudge_redraw()
        redraw_toggle = not redraw_toggle
        local data = redraw_toggle
            and "{\\p1\\alpha&HFF&\\bord0\\shad0}m 0 0"
            or "{\\p1\\alpha&HFF&\\bord0\\shad0}m 0 0 "
        mp.command_native_async({
            name = "osd-overlay",
            id = REDRAW_OVERLAY_ID,
            format = "ass-events",
            data = data,
        }, noop)
    end

    local function clear_redraw_overlay()
        mp.command_native_async({
            name = "osd-overlay",
            id = REDRAW_OVERLAY_ID,
            format = "none",
            data = "",
        }, noop)
    end

    local function publish_shader_state(snapshot)
        local rendering = snapshot.shaderActive and snapshot.reason == "active"
        if active ~= rendering then
            active = rendering
            mp.set_property_native(STATUS, active and "active" or "idle")
        end
        set_supported_prop(snapshot.shaderActive)
        publish_state(snapshot)
    end

    ---@param sig string
    ---@param snapshot GlassStateSnapshot
    local function apply_shader_opts(sig, snapshot)
        if pending_sig == nil and sig == last_sig then
            publish_shader_state(snapshot)
            return
        end

        -- Keep the most recent request waiting on these exact options.
        pending_state = snapshot
        publish_state({
            seq = snapshot.seq,
            voSupported = snapshot.voSupported,
            shaderLoaded = loaded,
            shaderActive = false,
            warming = true,
            reason = "shader-options-pending",
        })
        if pending_sig == sig then
            return
        end
        pending_sig = sig
        opts_gen = opts_gen + 1
        local gen = opts_gen
        mp.command_native_async(
            { "change-list", "glsl-shader-opts", "add", sig },
            function(success, _, err)
                if gen ~= opts_gen then
                    return
                end
                local confirmed = pending_state
                pending_sig = nil
                pending_state = nil
                if not success or err ~= nil then
                    last_sig = nil
                    confirmed.shaderActive = false
                    confirmed.videoBounds = nil
                    confirmed.reason = "shader-opts-error"
                    confirmed.error = tostring(err or "glsl-shader-opts update failed")
                    msg.warn("Liquid Glass shader options failed: " .. confirmed.error)
                else
                    last_sig = sig
                    if confirmed.reason == "active" then
                        nudge_redraw()
                    end
                end
                publish_shader_state(confirmed)
            end
        )
    end

    ---@return boolean vo_ok
    ---@return boolean warming
    ---@return string reason
    local function check_vo_state()
        local idle = mp.get_property_bool("idle-active", true)
        local vid = mp.get_property("vid")
        local has_video_track = (vid ~= nil and vid ~= "no" and vid ~= "false")

        local vo = mp.get_property("current-vo")
        if vo == nil or vo == "" then
            if not idle and has_video_track then
                return false, true, "vo-warming"
            end
            if idle then
                return false, false, "idle"
            end
            return false, false, "no-video-output"
        end
        if vo ~= "gpu-next" then
            return false, false, "unsupported-vo:" .. tostring(vo)
        end

        local vo_params = mp.get_property_native("video-out-params")
        if not vo_params then
            if not idle and has_video_track then
                return false, true, "video-params-warming"
            end
            return false, false, "no-video-params"
        end

        local rotate = mp.get_property_number("video-out-params/rotate", 0) or 0
        if rotate % 360 ~= 0 then
            return false, false, "rotated-video"
        end
        return true, false, "ok"
    end

    function material.clear(seq, reason, warming)
        latest_seq = math_max(latest_seq, seq)
        set_video_bounds("")
        local snapshot = {
            seq = latest_seq,
            voSupported = false,
            shaderLoaded = loaded,
            shaderActive = false,
            warming = warming,
            reason = reason,
            error = attach_error,
        }
        if active then clear_redraw_overlay() end
        if loaded then
            apply_shader_opts("mzg_on=0", snapshot)
        else
            opts_gen = opts_gen + 1
            pending_sig = nil
            pending_state = nil
            last_sig = nil
            publish_shader_state(snapshot)
        end
    end

    ---@param params GlassUpdateParams
    function material.update(params)
        local seq = tonumber(params.seq)
        if seq and seq > latest_seq then
            latest_seq = seq
        end

        local vo_ok, warming, vo_reason = check_vo_state()
        if not vo_ok then
            material.clear(latest_seq, vo_reason, warming)
            return
        end

        local dimensions = params.dimensions
        if type(dimensions) ~= "table" then
            material.clear(latest_seq, "dimensions-warming", true)
            return
        end

        local W = tonumber(dimensions.w) or 0
        local H = tonumber(dimensions.h) or 0
        local raw_ml = tonumber(dimensions.ml) or 0
        local raw_mr = tonumber(dimensions.mr) or 0
        local raw_mt = tonumber(dimensions.mt) or 0
        local raw_mb = tonumber(dimensions.mb) or 0
        -- mpv reports negative margins when video-zoom or panscan overflows the window,
        -- whereas //!HOOK OUTPUT renders strictly inside the screen-clipped video rect.
        local ml = math_max(0, math_min(W, raw_ml))
        local mr = math_max(0, math_min(W, raw_mr))
        local mt = math_max(0, math_min(H, raw_mt))
        local mb = math_max(0, math_min(H, raw_mb))
        local vw = W - ml - mr
        local vh = H - mt - mb
        if W <= 0 or H <= 0 or vw <= 0 or vh <= 0 then
            material.clear(latest_seq, "dimensions-warming", true)
            return
        end

        if not ensure_shader_attached() then
            material.clear(latest_seq, "shader-attach-failed", false)
            return
        end

        -- Pass normalized active video frame bounds [0..1] for the hybrid CSS backdrop on black bars
        local b_left = ml / W
        local b_top = mt / H
        local b_right = (W - mr) / W
        local b_bottom = (H - mb) / H
        local bounds_arr = { b_left, b_top, b_right, b_bottom }
        set_video_bounds(
            string_format("%.5f,%.5f,%.5f,%.5f", b_left, b_top, b_right, b_bottom)
        )

        local surfaces = params.surfaces
        local list = type(surfaces) == "table" and surfaces or {}
        local viewport_w = tonumber(params.viewportW)
        local viewport_h = tonumber(params.viewportH)
        local dpr = tonumber(params.dpr)
        local vw_css = (viewport_w and viewport_w > 0) and viewport_w or W
        local vh_css = (viewport_h and viewport_h > 0) and viewport_h or H
        local raw_sx = W / vw_css
        local raw_sy = H / vh_css
        local base_dpr = (dpr and dpr > 0) and dpr or raw_sy
        local in_sync = (math_abs(raw_sx - base_dpr) / base_dpr < 0.04)
            and (math_abs(raw_sy - base_dpr) / base_dpr < 0.04)
        local sy = in_sync and raw_sy or base_dpr
        local ref_deg = math_max(0, math_min(10, tonumber(params.refraction) or 5))
        local ref_scale = ref_deg <= 5
            and (ref_deg * 0.2)
            or (1.0 + (ref_deg - 5) * 0.24)
        local disp_deg = math_max(0, math_min(10, tonumber(params.dispersion) or 5))
        local disp_scale = disp_deg <= 5
            and (disp_deg * 0.2)
            or (1.0 + (disp_deg - 5) * 0.24)
        local blur_val = tonumber(params.blur)
        local blur_clamped = blur_val ~= nil and math_max(0, math_min(100, blur_val)) or 90

        local parts = {
            string_format("lg_blur=%.2f", blur_clamped / 100),
            string_format("lg_disp=%.3f", disp_scale),
            string_format("lg_refraction=%.3f", ref_scale),
            "mzg_lens=1",
            "mzg_on=1",
            "mzg_strength=1.0",
            "mzg_tone=1",
            string_format("mzg_unit=%.6f", sy / vh),
        }
        local n_parts = 8

        local overlaps = false
        for idx = 1, MAX_SLOTS do
            local rect = list[idx]
            local prefix = SLOT_PREFIXES[idx]
            if type(rect) == "table" and rect.w and rect.h and rect.w > 0 and rect.h > 0 then
                local sx, sy_px, sw, sh
                if in_sync then
                    sx = rect.x * W
                    sy_px = rect.y * H
                    sw = rect.w * W
                    sh = rect.h * H
                else
                    local w_px = (rect.w * vw_css) * sy
                    local h_px = (rect.h * vh_css) * sy
                    sh = h_px
                    if rect.y + rect.h > 0.65 then
                        local bottom_margin = (1.0 - (rect.y + rect.h)) * vh_css * sy
                        sy_px = H - bottom_margin - sh
                    elseif rect.y < 0.35 then
                        sy_px = (rect.y * vh_css) * sy
                    else
                        sy_px = (H - sh) * 0.5
                    end

                    if rect.w > 0.82 then
                        local left_margin = (rect.x * vw_css) * sy
                        local right_margin = ((1.0 - (rect.x + rect.w)) * vw_css) * sy
                        sx = left_margin
                        sw = math_max(1, W - left_margin - right_margin)
                    elseif rect.x + rect.w > 0.85 and rect.x > 0.40 then
                        sw = w_px
                        local right_margin = ((1.0 - (rect.x + rect.w)) * vw_css) * sy
                        sx = W - right_margin - sw
                    elseif math_abs((rect.x + rect.w * 0.5) - 0.5) < 0.08 then
                        sw = w_px
                        sx = (W - sw) * 0.5
                    else
                        sw = w_px
                        sx = (rect.x * vw_css) * sy
                    end
                end
                local sr = math_max(0, tonumber(rect.r) or 0) * sy
                if rect.dockedBottom and sr > 0 then
                    sh = sh + sr
                end
                local nx = (sx - ml) / vw
                local ny = (sy_px - mt) / vh
                local nw = sw / vw
                local nh = sh / vh
                local nr = sr / vh
                local na = math_max(0, math_min(1, tonumber(rect.a) or 1))
                local nf = math_max(0, math_min(2, tonumber(rect.f) or 0))
                if na > 0.005 and nx < 1 and ny < 1 and nx + nw > 0 and ny + nh > 0 then
                    overlaps = true
                    n_parts = n_parts + 1
                    parts[n_parts] = string_format(
                        "%sx=%.5f,%sy=%.5f,%sw=%.5f,%sh=%.5f,%sr=%.5f,%sa=%.2f,%sf=%.2f",
                        prefix, nx, prefix, ny, prefix, nw, prefix, nh, prefix, nr, prefix, na, prefix, nf
                    )
                else
                    n_parts = n_parts + 1
                    parts[n_parts] = prefix .. "w=0"
                end
            else
                n_parts = n_parts + 1
                parts[n_parts] = prefix .. "w=0"
            end
        end

        local top_blur = params.topBlur
        if type(top_blur) == "table" and top_blur.h and top_blur.h > 0 then
            local raw_ty = tonumber(top_blur.y) or 0
            local ty_px = in_sync and (raw_ty * H) or (raw_ty * vh_css * sy)
            local th_px = in_sync and (top_blur.h * H) or (top_blur.h * vh_css * sy)
            local ta = math_max(0, math_min(1, tonumber(top_blur.a) or 0))
            local ny_t = (ty_px - mt) / vh
            local nh_t = th_px / vh
            if ta > 0.005 and ny_t < 1 and ny_t + nh_t > 0 then
                overlaps = true
                n_parts = n_parts + 1
                parts[n_parts] = string_format(
                    "mzg_top_y=%.5f,mzg_top_h=%.5f,mzg_top_a=%.3f",
                    ny_t, nh_t, ta
                )
            else
                n_parts = n_parts + 1
                parts[n_parts] = "mzg_top_y=0.00000,mzg_top_h=0.00000,mzg_top_a=0.000"
            end
        else
            n_parts = n_parts + 1
            parts[n_parts] = "mzg_top_y=0.00000,mzg_top_h=0.00000,mzg_top_a=0.000"
        end

        local tint = params.tint
        if type(tint) == "table" then
            local tr = math_max(0, math_min(1, tonumber(tint.r) or 0))
            local tg = math_max(0, math_min(1, tonumber(tint.g) or 0))
            local tb = math_max(0, math_min(1, tonumber(tint.b) or 0))
            local ta = math_max(0, math_min(1, tonumber(tint.a) or 0))
            n_parts = n_parts + 1
            parts[n_parts] = string_format(
                "mzg_tint_r=%.3f,mzg_tint_g=%.3f,mzg_tint_b=%.3f,mzg_tint_a=%.3f",
                tr, tg, tb, ta
            )
        else
            n_parts = n_parts + 1
            parts[n_parts] = "mzg_tint_r=0.000,mzg_tint_g=0.000,mzg_tint_b=0.000,mzg_tint_a=0.000"
        end

        local sig = overlaps and table_concat(parts, ",") or "mzg_on=0"
        if not overlaps and active then clear_redraw_overlay() end
        apply_shader_opts(sig, {
            seq = latest_seq,
            voSupported = true,
            shaderLoaded = loaded,
            shaderActive = true,
            warming = false,
            videoBounds = bounds_arr,
            reason = overlaps and "active" or "idle-no-overlap",
        })
    end

    function material.shutdown()
        opts_gen = opts_gen + 1
        set_video_bounds("")
        set_supported_prop(false)
        if active or loaded then
            mp.command_native_async({ "change-list", "glsl-shader-opts", "add", "mzg_on=0" }, noop)
            clear_redraw_overlay()
        end
        if loaded then
            mp.command_native_async({ "change-list", "glsl-shaders", "remove", shader }, noop)
            loaded = false
        end
        active = false
        last_sig = nil
        mp.set_property_native(STATUS, "idle")
        publish_state({
            seq = latest_seq,
            voSupported = false,
            shaderLoaded = false,
            shaderActive = false,
            warming = false,
            videoBounds = nil,
            reason = "shutdown",
            error = nil,
        })
    end

    ensure_shader_attached()
    mp.set_property_native(STATUS, "idle")
    set_supported_prop(false)
    local vo_ok, warming, init_reason = check_vo_state()
    local snapshot = {
        seq = 0,
        voSupported = vo_ok,
        shaderLoaded = loaded,
        shaderActive = false,
        warming = warming,
        videoBounds = nil,
        reason = loaded and init_reason or "shader-attach-failed",
        error = attach_error,
    }
    if loaded then
        apply_shader_opts("mzg_on=0", snapshot)
    else
        publish_state(snapshot)
    end
    return material
end

return Glass
