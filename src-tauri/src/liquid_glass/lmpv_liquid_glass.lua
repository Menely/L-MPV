local debug_getinfo = debug.getinfo
local debug_traceback = debug.traceback
local math_max = math.max
local math_min = math.min
local mp = require("mp")
local msg = require("mp.msg")
local tonumber = tonumber
local tostring = tostring
local type = type
local utils = require("mp.utils")
local xpcall = xpcall

local base = utils.split_path(debug_getinfo(1, "S").source:sub(2))
package.path = utils.join_path(base, "?.lua") .. ";" .. package.path

local glass = require("glass").new(base)

local READY = "user-data/lmpv-liquid-glass-ready"
local dimensions = mp.get_property_native("osd-dimensions")
local loaded_media = not mp.get_property_bool("idle-active", true)

---@class ActiveGlassConfig
---@field seq integer
---@field active boolean
---@field blur number
---@field refraction number
---@field dispersion number
---@field viewportW number
---@field viewportH number
---@field dpr number
---@field surfaces table
---@field topBlur table|nil
---@field tint table|nil

---@type ActiveGlassConfig|nil
local config = nil
local last_seq = 0

---@param seq_override integer|nil
local function refresh(seq_override)
    local seq = seq_override or last_seq
    if not (config and config.active) then
        glass.clear(seq, "disabled", false)
        return
    end
    if not loaded_media then
        local idle = mp.get_property_bool("idle-active", true)
        glass.clear(seq, idle and "idle" or "media-loading", not idle)
        return
    end
    glass.update({
        seq = seq,
        dimensions = dimensions,
        surfaces = config.surfaces,
        viewportW = config.viewportW,
        viewportH = config.viewportH,
        dpr = config.dpr,
        blur = config.blur,
        topBlur = config.topBlur,
        tint = config.tint,
        refraction = config.refraction,
        dispersion = config.dispersion,
    })
end

mp.register_script_message("config", function(json)
    local ok, parsed = xpcall(utils.parse_json, debug_traceback, json)
    if not ok or type(parsed) ~= "table" then
        msg.warn("Liquid Glass invalid config JSON: " .. tostring(parsed))
        return
    end

    local incoming_seq = tonumber(parsed.seq)
    if incoming_seq then
        if incoming_seq <= last_seq then return end
        last_seq = incoming_seq
    end

    if not parsed.active then
        config = nil
        glass.clear(last_seq, "disabled", false)
        return
    end

    local raw_blur = tonumber(parsed.blur)
    local raw_ref = tonumber(parsed.refraction)
    local raw_disp = tonumber(parsed.dispersion)

    config = {
        seq = last_seq,
        active = true,
        blur = raw_blur ~= nil and math_max(0, math_min(100, raw_blur)) or 90,
        refraction = raw_ref ~= nil and math_max(0, math_min(10, raw_ref)) or 5,
        dispersion = raw_disp ~= nil and math_max(0, math_min(10, raw_disp)) or 5,
        viewportW = tonumber(parsed.viewportW) or 0,
        viewportH = tonumber(parsed.viewportH) or 0,
        dpr = tonumber(parsed.dpr) or 1,
        surfaces = type(parsed.surfaces) == "table" and parsed.surfaces or {},
        topBlur = type(parsed.topBlur) == "table" and parsed.topBlur or nil,
        tint = type(parsed.tint) == "table" and parsed.tint or nil,
    }
    if mp.get_property_native("video-out-params") or not mp.get_property_bool("idle-active", true) then
        loaded_media = true
    end
    refresh(last_seq)
end)

mp.observe_property("osd-dimensions", "native", function(_, value)
    dimensions = value
    refresh(nil)
end)

mp.observe_property("video-out-params", "native", function(_, value)
    if value then
        loaded_media = true
    end
    refresh(nil)
end)

mp.observe_property("current-vo", "string", function()
    refresh(nil)
end)

mp.register_event("start-file", function()
    loaded_media = true
    refresh(nil)
end)

mp.register_event("file-loaded", function()
    loaded_media = true
    refresh(nil)
end)

mp.register_event("end-file", function()
    loaded_media = false
    glass.clear(last_seq, "end-file", false)
end)

mp.register_event("shutdown", function()
    glass.shutdown()
end)

mp.set_property_native(READY, true)
