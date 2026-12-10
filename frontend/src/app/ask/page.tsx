import { lazy, Suspense, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { MessageCircleQuestion } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { EmptyState } from '@/components/ui/empty-state';
import { useRouter } from '@/lib/navigation';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import {
  askMeetings,
  cancelAsk,
  loadLastExchange,
  MAX_QUESTION_LENGTH,
  saveLastExchange,
  shownSources,
  sourcePlace,
  type AskExchange,
  type AskSource,
} from '@/lib/ask';

const MarkdownContent = lazy(() => import('@/components/AISummary/MarkdownContent'));

const EXAMPLES = ['What did we decide about the launch date?', 'Who is working on the budget?'];

function SourceRow({ source, onOpen }: { source: AskSource; onOpen: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full gap-3 rounded-control px-3 py-2.5 text-left transition-colors duration-150 ease-out hover:bg-fill"
      >
        <span className="mt-px w-5 shrink-0 text-small tabular-nums text-muted">{source.number}</span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="truncate text-body font-medium text-ink">{source.meetingTitle}</span>
            <span className="text-small text-muted">{sourcePlace(source)}</span>
          </span>
          <span className="mt-0.5 line-clamp-3 block text-small text-text">{source.text}</span>
        </span>
      </button>
    </li>
  );
}

export default function AskPage() {
  const router = useRouter();
  const { isRecording } = useRecordingState();
  const [question, setQuestion] = useState('');
  const [exchange, setExchange] = useState<AskExchange | null>(() => loadLastExchange());
  const [asking, setAsking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    inputRef.current?.focus();
    return () => {
      live.current = false;
    };
  }, []);

  const ask = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || asking) return;
    setAsking(trimmed);
    setError(null);
    try {
      const result = await askMeetings(trimmed);
      const next = { question: trimmed, result };
      saveLastExchange(next);
      if (!live.current) return;
      setExchange(next);
      setQuestion('');
    } catch (err) {
      if (!live.current) return;
      const message = typeof err === 'string' ? err : err instanceof Error ? err.message : String(err);
      if (message !== 'Stopped.') setError(message);
    } finally {
      if (live.current) setAsking(null);
    }
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void ask(question);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void ask(question);
    }
  };

  const sources = exchange ? shownSources(exchange.result.sources) : [];

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto bg-bg">
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-6 py-6 lg:px-8 lg:py-8">
        <header>
          <h1 className="text-heading font-semibold tracking-[-0.01em] text-ink">Ask</h1>
          <p className="mt-1 text-body text-muted">
            Ask about your past meetings. Answers come from your transcripts and summaries, worked out on this computer.
          </p>
        </header>

        <form onSubmit={onSubmit} className="flex flex-col gap-2">
          <Textarea
            ref={inputRef}
            rows={2}
            value={question}
            maxLength={MAX_QUESTION_LENGTH}
            onChange={(event) => setQuestion(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="What did we decide about…"
            aria-label="Question"
            disabled={!!asking}
            className="resize-none"
          />
          <div className="flex items-center justify-end gap-2">
            {isRecording && !asking && (
              <span className="mr-auto text-small text-muted">You can ask once the recording stops.</span>
            )}
            {asking ? (
              <Button type="button" variant="secondary" size="sm" onClick={() => void cancelAsk()}>
                Stop
              </Button>
            ) : (
              <Button type="submit" size="sm" disabled={!question.trim() || isRecording}>
                Ask
              </Button>
            )}
          </div>
        </form>

        {error && (
          <p role="alert" className="text-small text-rec">
            {error}
          </p>
        )}

        {asking ? (
          <div className="flex items-start gap-3" aria-live="polite">
            <Spinner size={16} className="mt-0.5" />
            <div>
              <p className="text-body text-ink">{asking}</p>
              <p className="mt-0.5 text-small text-muted">Reading your meetings. This can take a minute.</p>
            </div>
          </div>
        ) : exchange ? (
          <section aria-label="Answer" className="flex flex-col gap-4">
            <p className="text-body font-medium text-ink">{exchange.question}</p>
            {exchange.result.answer ? (
              <Suspense fallback={<Spinner size={16} />}>
                <MarkdownContent markdown={exchange.result.answer} />
              </Suspense>
            ) : (
              <p className="text-body text-muted">No meeting mentions that. Try other words, like a name or a topic.</p>
            )}
            {sources.length > 0 && (
              <div>
                <h2 className="mb-1 text-footnote font-semibold text-muted">Sources</h2>
                <ul className="-mx-3 flex flex-col">
                  {sources.map((source) => (
                    <SourceRow
                      key={source.number}
                      source={source}
                      onOpen={() => router.push(`/meeting-details?id=${encodeURIComponent(source.meetingId)}`)}
                    />
                  ))}
                </ul>
              </div>
            )}
          </section>
        ) : (
          <EmptyState
            icon={<MessageCircleQuestion />}
            title="Ask about anything that was said"
            description="Decisions, names, dates, who agreed to what."
            action={EXAMPLES.map((example) => (
              <Button
                key={example}
                variant="secondary"
                size="sm"
                disabled={isRecording}
                onClick={() => {
                  setQuestion(example);
                  void ask(example);
                }}
              >
                {example}
              </Button>
            ))}
          />
        )}
      </div>
    </div>
  );
}
