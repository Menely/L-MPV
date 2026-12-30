import React from "react";
import {
  Aperture,
  AudioWaveform,
  BarChart3,
  Droplets,
  Eye,
  Globe,
  Keyboard,
  Layers,
  Palette,
  PanelsTopLeft,
  Scaling,
  SlidersHorizontal,
  Sparkles,
  Sun,
} from "lucide-react";
import { useTranslation } from "../../../../i18n/LanguageContext";
import {
  resolvePresetInterfaceTheme,
  type SettingsPreset,
} from "../../../../presets";
import { PLAYER_THEMES, type PlayerThemeId } from "../../../../theme/colors";

interface PresetBadgesProps {
  preset: SettingsPreset;
}

const RADIUS_LABEL_MAP: Readonly<Record<string, string>> = {
  none: "0px",
  minimal: "8px",
  default: "16px",
  smooth: "22px",
  pill: "30px",
};

export const PresetBadges: React.FC<PresetBadgesProps> = React.memo(function PresetBadges({
  preset,
}) {
  const { dict } = useTranslation();
  const { data } = preset;
  const isWindows = data.accentColor === "windows";
  const colorHex = isWindows ? "#7fc7ff" : data.accentColor;
  const themeConfig =
    data.playerTheme && Object.prototype.hasOwnProperty.call(PLAYER_THEMES, data.playerTheme)
      ? PLAYER_THEMES[data.playerTheme as PlayerThemeId]
      : null;

  let radiusText = "";
  if (data.uiRadius) {
    if (typeof data.uiRadius === "string") {
      radiusText = dict.settings.presets.radiusLabel(RADIUS_LABEL_MAP[data.uiRadius] || data.uiRadius);
    } else {
      radiusText = dict.settings.presets.radiusLabel(`${data.uiRadius.value ?? 16}px`);
    }
  }

  const scaleValue = data.uiScale?.value ?? 1.0;
  const scaleText =
    Math.round(scaleValue * 100) !== 100
      ? `${dict.settings.appearance.scale}: ${Math.round(scaleValue * 100)}%`
      : null;

  const hotkeyCount = data.customHotkeys ? Object.keys(data.customHotkeys).length : 0;

  const resolvedInterface = resolvePresetInterfaceTheme(data);
  const isGlassPreset = resolvedInterface === "glass";
  const interfaceLabel = resolvedInterface
    ? isGlassPreset
      ? "Liquid Glass"
      : "L-MPV"
    : null;
  const rawBarStyle = isGlassPreset
    ? (data.liquidGlassStyle || data.controlBarStyle)
    : (data.lmpvControlBarStyle || data.controlBarStyle);
  const barStyleLabel =
    rawBarStyle === "capsule"
      ? dict.settings.appearance.styleCapsule
      : rawBarStyle === "docked"
        ? `${dict.settings.appearance.styleClassic} · ${dict.settings.appearance.panelDocked}`
        : rawBarStyle
          ? `${dict.settings.appearance.styleClassic} · ${dict.settings.appearance.panelFloating}`
          : null;

  const glassTintId = (data.liquidGlassTint || "transparent") as string;
  const glassTintConfig =
    glassTintId !== "transparent" && Object.prototype.hasOwnProperty.call(PLAYER_THEMES, glassTintId)
      ? PLAYER_THEMES[glassTintId as PlayerThemeId]
      : null;
  const playerThemeLabels = dict.settings.appearance.colorScheme.playerThemes;
  const getThemeLabel = (id: string, fallback: string): string =>
    Object.prototype.hasOwnProperty.call(playerThemeLabels, id)
      ? playerThemeLabels[id]
      : fallback;

  return (
    <div className="preset-card__tags">
      {interfaceLabel && (
        <div className="preset-tag">
          <Layers size={12} />
          <span>{interfaceLabel}</span>
        </div>
      )}

      {barStyleLabel && (
        <div className="preset-tag">
          <Palette size={12} />
          <span>{barStyleLabel}</span>
        </div>
      )}

      {isGlassPreset ? (
        (() => {
          const tintName =
            glassTintId === "transparent"
              ? getThemeLabel("transparent", "Transparent")
              : getThemeLabel(glassTintId, glassTintConfig?.name || glassTintId);
          return (
            <div
              className="preset-tag"
              title={dict.settings.presets.glassTintTitle(tintName)}
            >
              {glassTintConfig ? (
                <span
                  className="preset-tag__color-dot"
                  style={{
                    backgroundColor: glassTintConfig.dotColor,
                    border: "1.5px solid rgba(255, 255, 255, 0.35)",
                  }}
                />
              ) : (
                <span className="preset-tag__color-dot preset-tag__color-dot--transparent" />
              )}
              <span>{dict.settings.presets.glassTintLabel(tintName)}</span>
            </div>
          );
        })()
      ) : (
        themeConfig &&
        (() => {
          const themeName = data.playerTheme
            ? getThemeLabel(data.playerTheme, themeConfig.name)
            : themeConfig.name;
          return (
            <div className="preset-tag" title={dict.settings.presets.themeTitle(themeName)}>
              <span
                className="preset-tag__color-dot"
                style={{
                  backgroundColor: themeConfig.dotColor,
                  border: "1.5px solid rgba(255, 255, 255, 0.35)",
                }}
              />
              <span>{dict.settings.presets.themeLabel(themeName)}</span>
            </div>
          );
        })()
      )}

      {data.accentColor && (
        <div className="preset-tag" title={dict.settings.presets.accentTitle(data.accentColor)}>
          <span
            className="preset-tag__color-dot"
            style={{
              backgroundColor: colorHex,
              boxShadow: "none",
            }}
          />
          <span>{isWindows ? "Windows" : data.accentColor.toUpperCase()}</span>
        </div>
      )}

      {data.glowIntensity && data.glowIntensity !== "off" && (
        <div className="preset-tag" title={dict.settings.presets.neonTitle}>
          <Sparkles size={12} color="var(--accent-text, var(--accent))" />
          <span>
            {data.glowIntensity === "soft"
              ? dict.settings.presets.neonSoft
              : data.glowIntensity === "medium"
                ? dict.settings.presets.neonBalance
                : dict.settings.presets.neonIntense}
          </span>
        </div>
      )}

      {data.ambient && (
        <div className="preset-tag">
          <Sun size={12} />
          <span>
            {data.ambient.mode === "blur"
              ? dict.settings.presets.ambientBlur
              : dict.settings.presets.ambientOff}
          </span>
        </div>
      )}

      {data.visualizer && (
        <div className="preset-tag" title={dict.settings.presets.visualizerTitle}>
          <AudioWaveform size={12} />
          <span>
            {data.visualizer.enabled && data.visualizer.placement !== "off"
              ? dict.settings.presets.visualizerMode(data.visualizer.mode)
              : dict.settings.presets.visualizerOff}
          </span>
        </div>
      )}

      {data.heatmap?.enabled && (
        <div className="preset-tag" title={dict.settings.presets.heatmapTitle}>
          <BarChart3 size={12} />
          <span>{dict.settings.presets.heatmapLabel(data.heatmap.style)}</span>
        </div>
      )}

      {isGlassPreset ? (
        <>
          {typeof data.liquidGlassBlur === "number" && (
            <div className="preset-tag" title={dict.settings.presets.glassBlurTitle}>
              <Droplets size={12} />
              <span>{dict.settings.presets.glassBlurLabel(Math.round(data.liquidGlassBlur))}</span>
            </div>
          )}
          {typeof data.liquidGlassRefraction === "number" && (
            <div className="preset-tag" title={dict.settings.presets.glassRefractionTitle}>
              <Aperture size={12} />
              <span>
                {dict.settings.presets.glassRefractionLabel(Math.round(data.liquidGlassRefraction))}
              </span>
            </div>
          )}
          {typeof data.liquidGlassDispersion === "number" && (
            <div className="preset-tag" title={dict.settings.presets.glassDispersionTitle}>
              <Sparkles size={12} />
              <span>
                {dict.settings.presets.glassDispersionLabel(Math.round(data.liquidGlassDispersion))}
              </span>
            </div>
          )}
        </>
      ) : (
        typeof data.uiOpacity === "number" &&
        data.uiOpacity < 1 && (
          <div className="preset-tag" title={dict.settings.presets.opacityTitle}>
            <Eye size={12} />
            <span>{Math.round(data.uiOpacity * 100)}%</span>
          </div>
        )
      )}

      {radiusText && (
        <div className="preset-tag" title={dict.settings.presets.radiusTitleTooltip}>
          <SlidersHorizontal size={12} />
          <span>{radiusText}</span>
        </div>
      )}

      {scaleText && (
        <div className="preset-tag" title={dict.settings.presets.scaleTitle}>
          <Scaling size={12} />
          <span>{scaleText}</span>
        </div>
      )}

      {hotkeyCount > 0 && (
        <div className="preset-tag" title={dict.settings.presets.hotkeysTitle}>
          <Keyboard size={12} />
          <span>{dict.settings.presets.hotkeysLabel(hotkeyCount)}</span>
        </div>
      )}

      {data.language && (
        <div
          className="preset-tag"
          title={`${dict.settings.general.languageTitle}: ${data.language.toUpperCase()}`}
        >
          <Globe size={12} />
          <span>{data.language.toUpperCase()}</span>
        </div>
      )}

      {data.settingsStyle && (
        <div
          className="preset-tag"
          title={`${dict.settings.appearance.settingsWindow.title}: ${
            data.settingsStyle === "modal"
              ? dict.settings.appearance.settingsWindow.modal
              : dict.settings.appearance.settingsWindow.sidebar
          }`}
        >
          <PanelsTopLeft size={12} />
          <span>
            {data.settingsStyle === "modal"
              ? dict.settings.appearance.settingsWindow.modal
              : dict.settings.appearance.settingsWindow.sidebar}
          </span>
        </div>
      )}
    </div>
  );
});
