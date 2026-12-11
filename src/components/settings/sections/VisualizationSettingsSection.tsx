import { memo, useCallback, useState } from "react";
import { Sparkles } from "lucide-react";
import { useTranslation } from "../../../i18n/LanguageContext";
import { AccordionSection } from "../components/AccordionSection";
import { HeatmapSettingsSection } from "./HeatmapSettingsSection";
import { VisualizerSettingsSection } from "./VisualizerSettingsSection";

type VisualizationSubSection = "heatmap" | "visualizer" | null;

interface VisualizationSettingsSectionProps {
  isOpen: boolean;
  sectionId?: string;
  onToggleSection?: (id: string) => void;
}

/**
 * Outer collapsible "Visualization" section containing two independent nested
 * accordions (Heatmap and Audio Visualizer). Inner toggles use local state so
 * opening/closing them never triggers the global outer single-open accordion handler.
 */
export const VisualizationSettingsSection = memo(function VisualizationSettingsSection({
  isOpen,
  sectionId,
  onToggleSection,
}: VisualizationSettingsSectionProps) {
  const { dict } = useTranslation();
  const [openSub, setOpenSub] = useState<VisualizationSubSection>(null);

  const toggleHeatmap = useCallback(() => {
    setOpenSub((prev) => (prev === "heatmap" ? null : "heatmap"));
  }, []);

  const toggleVisualizer = useCallback(() => {
    setOpenSub((prev) => (prev === "visualizer" ? null : "visualizer"));
  }, []);

  return (
    <AccordionSection
      isOpen={isOpen}
      sectionId={sectionId}
      onToggleSection={onToggleSection}
      icon={<Sparkles size={18} />}
      title={dict.settings.appearance.visualizationSection}
    >
      <div className="settings-subaccordions">
        <HeatmapSettingsSection
          isOpen={isOpen && openSub === "heatmap"}
          onToggle={toggleHeatmap}
        />
        <VisualizerSettingsSection
          isOpen={isOpen && openSub === "visualizer"}
          onToggle={toggleVisualizer}
        />
      </div>
    </AccordionSection>
  );
});
