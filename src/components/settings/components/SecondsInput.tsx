import "../../../styles/modals/settings/settings-control-buttons.css";

export interface SecondsInputProps {
  /** Input field name for accessibility and identification */
  name: string;
  /** Localized action label for screen readers */
  label: string;
  /** Unit suffix (e.g. "s" or localized) */
  unit: string;
  /** Current value in seconds */
  value: number;
  /** Whether input is enabled (default true) */
  enabled?: boolean;
  /** Maximum allowed seconds */
  maximum: number;
  /** Default value on blur when input is empty or zero */
  fallback: number;
  /** Value change handler */
  onChange: (value: number) => void;
}

/**
 * Compact numeric interval input in seconds for button visibility and hotkey settings.
 */
export function SecondsInput({
  name,
  label,
  unit,
  value,
  enabled = true,
  maximum,
  fallback,
  onChange,
}: SecondsInputProps) {
  return (
    <label className="control-buttons-settings__seconds">
      <input
        name={name}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        aria-label={`${label}, ${unit}`}
        value={value}
        disabled={!enabled}
        onChange={(event) =>
          onChange(Math.min(maximum, Number(event.target.value.replace(/\D/g, ""))))
        }
        onBlur={() => {
          if (value <= 0) onChange(fallback);
        }}
      />
      <span aria-hidden="true">{unit}</span>
    </label>
  );
}
