import { MinusIcon, PlusIcon } from './Icons';

interface Props {
  label?: string;
  value: number;
  min?: number;
  max?: number;
  onChange: (n: number) => void;
  disabled?: boolean;
}

export function Stepper({ label, value, min = 0, max = 100, onChange, disabled }: Props) {
  return (
    <div className={`stepper${disabled ? ' disabled' : ''}`} onClick={e => e.stopPropagation()}>
      {label && <span className="stepper-label">{label}</span>}
      <button type="button" aria-label={`Fewer ${label ?? ''}`} disabled={disabled || value <= min} onClick={() => onChange(value - 1)}>
        <MinusIcon width={16} height={16} />
      </button>
      <span className="stepper-value" aria-live="polite">{value}</span>
      <button type="button" aria-label={`More ${label ?? ''}`} disabled={disabled || value >= max} onClick={() => onChange(value + 1)}>
        <PlusIcon width={16} height={16} />
      </button>
    </div>
  );
}
