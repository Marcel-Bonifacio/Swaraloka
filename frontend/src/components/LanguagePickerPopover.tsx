import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Search } from "lucide-react";
import { LANGUAGE_OPTIONS } from "@/lib/summary-languages";
import { useRecentLanguages } from "@/hooks/useRecentLanguages";

interface LanguagePickerPopoverProps {
  value: string | null;
  onChange: (code: string | null) => void;
  onClose: () => void;
  mode?: "meeting" | "settings";
  autoSubtitle?: string;
}

export function LanguagePickerPopover({
  value,
  onChange,
  onClose,
  mode = "meeting",
  autoSubtitle,
}: LanguagePickerPopoverProps) {
  const { recents } = useRecentLanguages();
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const filter = query.trim().toLowerCase();

  const recentCodes = useMemo(() => new Set(recents), [recents]);

  const filteredAll = useMemo(() => {
    const options = mode === "meeting"
      ? LANGUAGE_OPTIONS.filter((l) => !recentCodes.has(l.code))
      : LANGUAGE_OPTIONS;
    if (!filter) return options;
    return options.filter(
      (l) =>
        l.code.toLowerCase().includes(filter) ||
        l.label.toLowerCase().includes(filter),
    );
  }, [filter, mode, recentCodes]);

  const recentsResolved = useMemo(
    () =>
      recents
        .map((code) => LANGUAGE_OPTIONS.find((l) => l.code === code))
        .filter((l): l is (typeof LANGUAGE_OPTIONS)[number] => Boolean(l))
        .filter(
          (l) =>
            !filter ||
            l.code.toLowerCase().includes(filter) ||
            l.label.toLowerCase().includes(filter),
        ),
    [recents, filter],
  );

  const showAuto = mode === "meeting" && (!filter || "auto-detect".includes(filter));
  const showRecents = mode === "meeting" && recentsResolved.length > 0;
  const hasNoResults =
    filteredAll.length === 0 && recentsResolved.length === 0 && !showAuto;

  const renderOption = (key: string, code: string | null, label: React.ReactNode) => {
    const selected = value === code;
    return (
      <button
        key={key}
        type="button"
        aria-pressed={selected}
        onClick={() => onChange(code)}
        className={`mx-1 flex w-[calc(100%-0.5rem)] items-center justify-between gap-2 rounded-control px-2.5 py-1.5 text-left text-body text-ink transition-colors duration-150 ease-out hover:bg-fill focus-visible:bg-fill ${
          selected ? "font-medium" : ""
        }`}
      >
        {label}
        {selected && <Check className="size-4 shrink-0 text-ink" aria-hidden="true" />}
      </button>
    );
  };

  const sectionHeading = (text: string) => (
    <div className="px-3.5 pb-1 pt-2 text-small font-medium text-muted">{text}</div>
  );

  return (
    <div
      ref={containerRef}
      className="surface-raised w-72 overflow-hidden rounded-card"
      role="dialog"
      aria-label="Summary language"
    >
      <div className="flex items-center gap-2 border-b border-border px-3.5 py-2">
        <Search className="size-4 shrink-0 text-muted" aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search"
          aria-label="Search languages"
          className="flex-1 border-none bg-transparent text-body text-ink outline-none placeholder:text-muted focus-visible:outline-none"
        />
      </div>

      <div className="custom-scrollbar max-h-80 overflow-y-auto py-1">
        {showRecents && (
          <>
            {sectionHeading("Recently used")}
            {recentsResolved.map((opt) =>
              renderOption(
                `recent-${opt.code}`,
                opt.code,
                <span>
                  {opt.label} <span className="text-small font-normal text-muted">{opt.code}</span>
                </span>,
              ),
            )}
            <div className="mx-3.5 my-1 h-px bg-border" />
          </>
        )}

        {showAuto &&
          renderOption(
            "auto",
            null,
            <span className="flex flex-col">
              <span>Auto-detect</span>
              {autoSubtitle && <span className="text-small font-normal text-muted">{autoSubtitle}</span>}
            </span>,
          )}

        {filteredAll.length > 0 && sectionHeading(mode === "meeting" ? "Other languages" : "All languages")}

        {filteredAll.map((opt) =>
          renderOption(
            `all-${opt.code}`,
            opt.code,
            <span>
              {opt.label} <span className="text-small font-normal text-muted">{opt.code}</span>
            </span>,
          ),
        )}

        {hasNoResults && <div className="px-3.5 py-2 text-body text-muted">No languages found.</div>}
      </div>
    </div>
  );
}
