"use client";

import { Button, TextArea, cn } from "@monorise-team/ui";
import { useId, useState, type KeyboardEvent } from "react";
import { MarkdownContent } from "./MarkdownContent";

export interface MarkdownFieldProps {
  readonly label?: string;
  readonly ariaLabel?: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder?: string;
  readonly rows?: number;
  readonly maxLength?: number;
  readonly disabled?: boolean;
  readonly error?: string | null;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly className?: string;
  readonly emptyPreviewText?: string;
}

/**
 * Pole Markdown z przełącznikiem Edytuj / Podgląd korzystającym z bezpiecznego renderera `MarkdownContent`.
 */
export function MarkdownField({
  label,
  ariaLabel,
  value,
  onChange,
  placeholder = "Możesz użyć składni Markdown…",
  rows = 4,
  maxLength = 10_000,
  disabled = false,
  error = null,
  onKeyDown,
  className,
  emptyPreviewText = "Brak treści do podglądu.",
}: MarkdownFieldProps) {
  const fieldId = useId();
  const [preview, setPreview] = useState(false);

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex items-center justify-between gap-2">
        {label ? (
          <label htmlFor={fieldId} className="text-sm text-text-secondary">
            {label}
          </label>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant={!preview ? "secondary" : "ghost"}
            size="xs"
            disabled={disabled}
            aria-pressed={!preview}
            onClick={() => setPreview(false)}
          >
            Edytuj
          </Button>
          <Button
            type="button"
            variant={preview ? "secondary" : "ghost"}
            size="xs"
            disabled={disabled}
            aria-pressed={preview}
            onClick={() => setPreview(true)}
          >
            Podgląd
          </Button>
        </div>
      </div>

      {preview ? (
        <div className="min-h-24 rounded-control border border-border-primary bg-bg-secondary/50 p-3">
          {value.trim().length > 0 ? (
            <MarkdownContent body={value} />
          ) : (
            <p className="text-sm text-text-tertiary">{emptyPreviewText}</p>
          )}
        </div>
      ) : (
        <TextArea
          id={fieldId}
          aria-label={!label ? ariaLabel : undefined}
          placeholder={placeholder}
          value={value}
          rows={rows}
          maxLength={maxLength}
          disabled={disabled}
          error={error}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
        />
      )}

      {preview && error ? (
        <p className="text-xs text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
