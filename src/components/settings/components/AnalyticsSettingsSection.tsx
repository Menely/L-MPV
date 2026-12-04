import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BarChart3, Check, Trash2 } from "lucide-react";
import { saveTextWithDialog } from "../../../utils/saveDialogExport";
import { ExportCheckMorphIcon } from "../../common/ExportCheckMorphIcon";
import { RefreshMorphIcon } from "../../common/RefreshMorphIcon";
import { useTranslation } from "../../../i18n/LanguageContext";
import { AccordionSection } from "./AccordionSection";
import { AnalyticsKpiGrid } from "./analytics/AnalyticsKpiGrid";
import { AnalyticsActivityChart } from "./analytics/AnalyticsActivityChart";
import { AnalyticsDonutCard } from "./analytics/AnalyticsDonutCard";
import { AnalyticsFeatureBars } from "./analytics/AnalyticsFeatureBars";
import { AnalyticsLanguagesCard } from "./analytics/AnalyticsLanguagesCard";
import { AnalyticsTables } from "./analytics/AnalyticsTables";
import {
  formatVideoCodecLabel,
  loadAnalyticsSummary,
  resetAnalyticsData,
  setAnalyticsEnabled,
  type AnalyticsSummary,
} from "../lib/analytics";

const PERIOD_OPTIONS = [7, 14, 30] as const;

/**
 * Секция локальной аналитики во вкладке «Система»:
 * KPI-сводка, графики по дням и часам суток, кольцевые диаграммы и таблицы форматов/контента.
 */
export function AnalyticsSettingsSection({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}) {
  const { dict, locale } = useTranslation();
  const labels = dict.settings.analytics;
  const [days, setDays] = useState<number>(14);
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [busy, setBusy] = useState<boolean>(false);
  const [refreshTrigger, setRefreshTrigger] = useState<number>(0);
  const [exportingPng, setExportingPng] = useState<boolean>(false);
  const [exportedPng, setExportedPng] = useState<boolean>(false);
  const [exportedJson, setExportedJson] = useState<boolean>(false);
  const [confirmReset, setConfirmReset] = useState<boolean>(false);

  const mountedRef = useRef(true);
  const hasLoadedRef = useRef(false);
  const requestSeqRef = useRef(0);
  const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pngTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jsonTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
      if (pngTimerRef.current) clearTimeout(pngTimerRef.current);
      if (jsonTimerRef.current) clearTimeout(jsonTimerRef.current);
    };
  }, []);

  const refresh = useCallback(async (targetDays: number, showBusy = false) => {
    const reqId = ++requestSeqRef.current;
    if (showBusy) setBusy(true);
    try {
      const data = await loadAnalyticsSummary(targetDays);
      if (mountedRef.current && reqId === requestSeqRef.current) {
        hasLoadedRef.current = true;
        setSummary(data);
      }
    } catch (err) {
      console.error("Ошибка загрузки аналитики:", err);
    } finally {
      if (mountedRef.current && showBusy && reqId === requestSeqRef.current) {
        setBusy(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }

    void refresh(days, !hasLoadedRef.current);

    let timer: ReturnType<typeof setInterval> | null = null;
    const startPolling = () => {
      if (timer || document.hidden) return;
      timer = setInterval(() => {
        if (!document.hidden) {
          void refresh(days, false);
        }
      }, 5000);
    };
    const stopPolling = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };
    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopPolling();
      } else {
        void refresh(days, false);
        startPolling();
      }
    };

    startPolling();
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      stopPolling();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [open, days, refresh]);

  const handleToggleEnabled = async (nextEnabled: boolean) => {
    setBusy(true);
    try {
      await setAnalyticsEnabled(nextEnabled);
      await refresh(days, false);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleReset = async () => {
    if (!confirmReset) {
      setConfirmReset(true);
      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setConfirmReset(false);
      }, 3500);
      return;
    }
    setConfirmReset(false);
    if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
    setBusy(true);
    try {
      await resetAnalyticsData();
      await refresh(days, false);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleExportJson = async () => {
    if (!summary) return;
    try {
      const savedPath = await saveTextWithDialog({
        title: labels.btnExport,
        defaultFileName: `l-mpv-analytics-${new Date().toISOString().slice(0, 10)}.json`,
        filterName: "JSON (*.json)",
        extensions: ["json"],
        content: JSON.stringify(summary, null, 2),
      });
      if (!savedPath || !mountedRef.current) return;
      setExportedJson(true);
      if (jsonTimerRef.current) clearTimeout(jsonTimerRef.current);
      jsonTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setExportedJson(false);
      }, 2200);
    } catch (err) {
      console.error("Ошибка экспорта аналитики в JSON:", err);
    }
  };

  const handleExportPng = async () => {
    if (!summary || exportingPng) return;
    setExportingPng(true);
    try {
      const { exportAnalyticsToPng } = await import("../lib/analyticsPngExport");
      const saved = await exportAnalyticsToPng({
        summary,
        locale,
        labels: {
          reportSubtitle: labels.sectionTitle,
          generatedAt: locale === "ru" ? "Снимок" : "Snapshot",
          saveDialogTitle: labels.btnExportPng,
          saveDialogFilter: locale === "ru" ? "Изображение PNG (*.png)" : "PNG Image (*.png)",
          kpiTotalTime: labels.kpiTotalTime,
          videoLabel: labels.videoLabel,
          audioLabel: labels.audioLabel,
          unknownLabel: labels.unknownLabel,
          kpiFiles: labels.kpiFiles,
          completedWord: labels.completedWord,
          avgSpeed: labels.avgSpeed,
          kpiUpscale: labels.kpiUpscale,
          ofVideoWord: labels.ofVideoWord,
          kpiEngine: labels.kpiEngine,
          launchesWord: labels.launchesWord,
          gpuDecodeWord: labels.gpuDecodeWord,
          dropsWord: labels.dropsWord,
          dailyTitle: labels.dailyChartTitle(days),
          hourlyTitle: labels.hourlyChartTitle,
          upscaleLabel: labels.upscaleLabel,
          peakLabel: labels.peakLabel,
          resolutionsTitle: labels.resolutionsTitle,
          codecsTitle: labels.codecsTitle,
          languagesTitle: labels.languagesTitle,
          audioLangTitle: labels.audioLangTitle,
          subLangTitle: labels.subLangTitle,
          audioCodecsLabel: locale === "ru" ? "Аудиокодеки" : "Audio codecs",
          totalLabel: labels.totalLabel,
          featuresTitle: labels.featuresTitle,
          gpuVsCpu: labels.gpuVsCpu,
          gpuShort: labels.gpuShort,
          cpuShort: labels.cpuShort,
          subtitlesLabel: labels.subtitlesLabel,
          liquidGlassLabel: labels.liquidGlassLabel,
          formatsTitle: labels.formatsTableTitle,
          colFormat: labels.colFormat,
          colOpened: labels.colOpened,
          colTime: labels.colTime,
          colShare: labels.colShare,
          topMediaTitle: labels.topMediaTitle,
          colFile: labels.colFile,
          colPlays: labels.colPlays,
          emptyTable: labels.noActivity,
          statusActive: locale === "ru" ? "Активен" : "Active",
          statusPaused: labels.statusPaused,
        },
      });
      if (saved && mountedRef.current) {
        setExportedPng(true);
        if (pngTimerRef.current) clearTimeout(pngTimerRef.current);
        pngTimerRef.current = setTimeout(() => {
          if (mountedRef.current) setExportedPng(false);
        }, 2200);
      }
    } catch (err) {
      console.error("Ошибка экспорта аналитики в PNG:", err);
    } finally {
      if (mountedRef.current) setExportingPng(false);
    }
  };

  const mapResolutionLabel = useCallback(
    (key: string) =>
      key === "Audio"
        ? labels.audioLabel
        : key === "Unknown"
          ? labels.unknownLabel
          : key,
    [labels.audioLabel, labels.unknownLabel],
  );

  const activityLabels = useMemo(
    () => ({
      dailyTitle: labels.dailyChartTitle(days),
      hourlyTitle: labels.hourlyChartTitle,
      videoLabel: labels.videoLabel,
      audioLabel: labels.audioLabel,
      upscaleLabel: labels.upscaleLabel,
      peakLabel: labels.peakLabel,
      noActivityYet: labels.noActivity,
    }),
    [labels, days],
  );

  const featureLabels = useMemo(
    () => ({
      title: labels.featuresTitle,
      gpuVsCpu: labels.gpuVsCpu,
      gpuShort: labels.gpuShort,
      cpuShort: labels.cpuShort,
      aiUpscale: labels.upscaleLabel,
      subtitles: labels.subtitlesLabel,
      liquidGlass: labels.liquidGlassLabel,
      ofTotal: labels.totalLabel,
    }),
    [labels],
  );

  const tableLabels = useMemo(
    () => ({
      formatsTitle: labels.formatsTableTitle,
      colFormat: labels.colFormat,
      colOpened: labels.colOpened,
      colTime: labels.colTime,
      colShare: labels.colShare,
      topMediaTitle: labels.topMediaTitle,
      colFile: labels.colFile,
      colPlays: labels.colPlays,
      emptyTable: labels.noActivity,
    }),
    [labels],
  );

  const languageLabels = useMemo(
    () => ({
      title: labels.languagesTitle,
      audioTitle: labels.audioLangTitle,
      subTitle: labels.subLangTitle,
      emptyLabel: labels.noActivity,
    }),
    [labels],
  );

  const kpiLabels = useMemo(
    () => ({
      totalTime: labels.kpiTotalTime,
      videoLabel: labels.videoLabel,
      audioLabel: labels.audioLabel,
      filesTitle: labels.kpiFiles,
      completedWord: labels.completedWord,
      avgSpeed: labels.avgSpeed,
      upscaleTitle: labels.kpiUpscale,
      ofVideoWord: labels.ofVideoWord,
      hardwareTitle: labels.kpiEngine,
      launchesWord: labels.launchesWord,
      gpuDecodeWord: labels.gpuDecodeWord,
      dropsWord: labels.dropsWord,
    }),
    [labels],
  );

  return (
    <AccordionSection
      isOpen={open}
      onToggle={onToggle}
      icon={<BarChart3 size={16} />}
      title={labels.sectionTitle}
    >
      <div className="system-analytics">
        {/* Верхняя панель управления в единую строку */}
        <div className="system-analytics__toolbar">
          <div className="system-analytics__toolbar-group">
            <div className="system-analytics-segmented" role="group" aria-label={labels.collectLabel}>
              <button
                type="button"
                className="system-analytics-segmented__btn"
                data-active={summary?.enabled !== false ? "true" : "false"}
                disabled={busy}
                onClick={() => handleToggleEnabled(true)}
              >
                {labels.collectOn}
              </button>
              <button
                type="button"
                className="system-analytics-segmented__btn"
                data-active={summary?.enabled === false ? "true" : "false"}
                disabled={busy}
                onClick={() => handleToggleEnabled(false)}
              >
                {labels.collectOff}
              </button>
            </div>

            <div className="system-analytics-segmented" role="group" aria-label={labels.periodLabel}>
              {PERIOD_OPTIONS.map((option) => (
                <button
                  key={option}
                  type="button"
                  className="system-analytics-segmented__btn"
                  data-active={days === option ? "true" : "false"}
                  onClick={() => setDays(option)}
                >
                  {labels.periodDays(option)}
                </button>
              ))}
            </div>
          </div>

          <div className="system-analytics__toolbar-group system-analytics__toolbar-group--actions">
            <button
              type="button"
              className={`system-analytics-action-btn${exportedPng ? " is-exported" : ""}`}
              disabled={!summary || exportingPng}
              onClick={() => void handleExportPng()}
              title={labels.btnExportPng}
              aria-label={labels.btnExportPng}
            >
              <ExportCheckMorphIcon
                variant="image"
                exported={exportedPng}
                size={16}
                strokeWidth={2.35}
              />
              <span>PNG</span>
            </button>
            <button
              type="button"
              className={`system-analytics-action-btn${exportedJson ? " is-exported" : ""}`}
              disabled={!summary}
              onClick={() => void handleExportJson()}
              title={labels.btnExport}
              aria-label={labels.btnExport}
            >
              <ExportCheckMorphIcon
                variant="download"
                exported={exportedJson}
                size={16}
                strokeWidth={2.35}
              />
              <span>JSON</span>
            </button>
            <button
              type="button"
              className="system-analytics-icon-btn"
              disabled={busy}
              onClick={() => {
                setRefreshTrigger((prev) => prev + 1);
                void refresh(days, true);
              }}
              title={labels.btnRefresh}
              aria-label={labels.btnRefresh}
            >
              <RefreshMorphIcon
                size={16}
                strokeWidth={2.4}
                spinning={busy}
                triggerKey={refreshTrigger}
              />
            </button>
            <button
              type="button"
              className={`system-analytics-icon-btn system-analytics-icon-btn--danger${
                confirmReset ? " is-confirming" : ""
              }`}
              disabled={busy || !summary}
              onClick={handleReset}
              title={confirmReset ? labels.btnConfirmReset : labels.btnReset}
              aria-label={confirmReset ? labels.btnConfirmReset : labels.btnReset}
            >
              {confirmReset ? (
                <Check size={16} strokeWidth={2.6} aria-hidden="true" />
              ) : (
                <Trash2 size={16} strokeWidth={2.35} aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {summary && (
          <>
            <AnalyticsKpiGrid
              summary={summary}
              locale={locale}
              labels={kpiLabels}
            />

            <AnalyticsActivityChart
              daily={summary.daily_series}
              hourly={summary.hourly_activity}
              locale={locale}
              labels={activityLabels}
            />

            <div className="system-analytics-donuts-grid">
              <AnalyticsDonutCard
                title={labels.resolutionsTitle}
                emptyLabel={labels.noActivity}
                totalLabel={labels.totalLabel}
                rows={summary.resolutions}
                locale={locale}
                labelMapper={mapResolutionLabel}
              />
              <AnalyticsDonutCard
                title={labels.codecsTitle}
                emptyLabel={labels.noActivity}
                totalLabel={labels.totalLabel}
                rows={summary.video_codecs}
                locale={locale}
                labelMapper={formatVideoCodecLabel}
              />
            </div>

            <AnalyticsFeatureBars
              summary={summary}
              locale={locale}
              labels={featureLabels}
            />

            <AnalyticsLanguagesCard
              audioLanguages={summary.audio_languages}
              subtitleLanguages={summary.subtitle_languages}
              locale={locale}
              labels={languageLabels}
            />

            <AnalyticsTables
              containers={summary.containers}
              topMedia={summary.top_media}
              locale={locale}
              labels={tableLabels}
            />
          </>
        )}
      </div>
    </AccordionSection>
  );
}
