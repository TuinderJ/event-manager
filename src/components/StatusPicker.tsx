import { STATUS, type StatusTag } from '../lib/format';

interface Props {
  options: StatusTag[];
  value: StatusTag | null;
  onChange: (s: StatusTag) => void;
  pending?: boolean;
  disabled?: boolean;
}

/** Segmented status control; the colored bubble slides to the selected option. */
export function StatusPicker({ options, value, onChange, pending, disabled }: Props) {
  const index = value ? options.indexOf(value) : -1;
  const style = { '--n': options.length, '--i': Math.max(index, 0) } as React.CSSProperties;
  return (
    <div
      className={`picker${pending ? ' pending' : ''}${disabled ? ' disabled' : ''}`}
      style={style}
      data-selected={value ? STATUS[value].cls : undefined}
      role="radiogroup"
      aria-busy={pending}
    >
      <div className={`picker-bubble status-bg-${value ? STATUS[value].cls : 'none'}${index < 0 ? ' hidden' : ''}`} />
      {options.map(o => (
        <button
          key={o}
          type="button"
          role="radio"
          aria-checked={o === value}
          className={`picker-option${o === value ? ' selected' : ''}`}
          disabled={pending || disabled}
          onClick={e => {
            e.stopPropagation();
            if (o !== value) onChange(o);
          }}
        >
          {STATUS[o].label}
        </button>
      ))}
    </div>
  );
}
