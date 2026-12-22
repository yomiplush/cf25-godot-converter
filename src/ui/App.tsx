import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { issue, type Issue } from '../core/diagnostics.ts';
import { limitValue } from '../core/limits.ts';
import { ISSUE_TEXT, UI_TEXT, issueText, type Language } from '../report/messages.ts';
import type { Stage } from '../worker/protocol.ts';
import demoDocument from '../../fixtures/demo-project.json';
import { createConversionRunner } from './create-runner.ts';
import type {
  ConversionRunner,
  Counts,
  ProfileFacts,
  StartInput,
} from './conversion-types.ts';
import { EXTRA_TEXT, STAGE_TEXT, interpolateCounts, text } from './i18n.ts';

type Phase = 'booting' | 'idle' | 'probing' | 'converting' | 'done' | 'failed' | 'canceled';

interface SaveFilePickerWindow extends Window {
  showSaveFilePicker?: (options: {
    suggestedName?: string;
    types?: { description: string; accept: Record<string, string[]> }[];
  }) => Promise<{
    createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void> }>;
  }>;
}

const DEMO_TEXT = JSON.stringify(demoDocument);
/** A demo IR document is a few kilobytes; anything far larger is not one. */
const MAX_DEMO_JSON_BYTES = 8 * 1024 * 1024;

export function App() {
  const [language, setLanguage] = useState<Language>('ja');
  const [phase, setPhase] = useState<Phase>('booting');
  const [runnerKind, setRunnerKind] = useState<ConversionRunner['kind'] | null>(null);
  const [sourceName, setSourceName] = useState<string | null>(null);
  const [demo, setDemo] = useState(false);
  const [issues, setIssues] = useState<readonly Issue[]>([]);
  const [progress, setProgress] = useState<{ stage: Stage; done: number; total: number } | null>(null);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [archive, setArchive] = useState<{ blob: Blob; name: string } | null>(null);
  const [profile, setProfile] = useState<ProfileFacts | null>(null);
  const [partial, setPartial] = useState(false);
  const [runnerUnavailable, setRunnerUnavailable] = useState(false);
  const [lastInput, setLastInput] = useState<StartInput | null>(null);

  const runner = useRef<ConversionRunner | null>(null);
  const previewRef = useRef<string | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);

  const t = useCallback((key: keyof typeof UI_TEXT) => UI_TEXT[key][language], [language]);
  const x = useCallback((key: keyof typeof EXTRA_TEXT) => text(key, language), [language]);

  const releasePreview = useCallback(() => {
    if (previewRef.current !== null) {
      URL.revokeObjectURL(previewRef.current);
      previewRef.current = null;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void createConversionRunner()
      .then((choice) => {
        if (cancelled) {
          choice.runner.dispose();
          return;
        }
        runner.current = choice.runner;
        setRunnerKind(choice.runner.kind);
        setPhase('idle');
      })
      .catch(() => {
        if (!cancelled) {
          setRunnerUnavailable(true);
          setPhase('failed');
        }
      });
    return () => {
      cancelled = true;
      runner.current?.dispose();
      releasePreview();
    };
  }, [releasePreview]);

  const reset = useCallback(() => {
    releasePreview();
    setPreviewUrl(null);
    setArchive(null);
    setIssues([]);
    setCounts(null);
    setProgress(null);
    setProfile(null);
    setPartial(false);
  }, [releasePreview]);

  const failLocally = useCallback((codeOrIssue: Issue) => {
    setIssues([codeOrIssue]);
    setPhase('failed');
  }, []);

  const begin = useCallback(
    (input: StartInput) => {
      const active = runner.current;
      if (active === null) {
        failLocally(issue('E_WORKER_FAILED', { code: 'no-runner' }));
        return;
      }
      reset();
      setSourceName(input.name);
      setDemo(input.kind === 'demo-json');
      setLastInput(input);
      setPhase(input.kind === 'demo-json' ? 'converting' : 'probing');

      active.start(input, {
        onInventory: (info) => {
          setCounts(info.counts);
          setPartial(info.partial);
          if (info.profile !== undefined) setProfile(info.profile);
        },
        onProgress: (stage, done, total) => setProgress({ stage, done, total }),
        onIssue: (entry) => setIssues((previous) => [...previous, entry]),
        onPreview: (url) => {
          releasePreview();
          previewRef.current = url;
          setPreviewUrl(url);
        },
        onDone: (blob, fileName) => {
          setArchive({ blob, name: fileName });
          setPhase('done');
          // A finished job cannot be retried; release the retained input bytes.
          setLastInput(null);
        },
        onFailed: (failedIssues, facts) => {
          setIssues(failedIssues);
          if (facts !== undefined) setProfile(facts);
          setPhase('failed');
        },
      });
    },
    [failLocally, releasePreview, reset],
  );

  const handleFile = useCallback(
    async (file: File) => {
      // A programmatic file input can deliver a file before the runner exists
      // (the picker is disabled, but automation and drag-and-drop are not).
      if (runner.current === null) return;
      if (file.size === 0) {
        failLocally(issue('E_INPUT_EMPTY'));
        setSourceName(file.name);
        return;
      }
      const isJson = file.name.toLowerCase().endsWith('.json');
      const budget = isJson ? Math.min(MAX_DEMO_JSON_BYTES, limitValue('maxInputBytes')) : limitValue('maxInputBytes');
      if (file.size > budget) {
        setSourceName(file.name);
        failLocally(issue('E_LIMIT_EXCEEDED', { limit: budget, value: file.size }));
        return;
      }
      if (isJson) {
        begin({ kind: 'demo-json', name: file.name, text: await file.text() });
        return;
      }
      const bytes = await file.arrayBuffer();
      begin({ kind: 'mfa', name: file.name, bytes, size: file.size });
    },
    [begin, failLocally],
  );

  const onDrop = useCallback(
    (event: DragEvent) => {
      event.preventDefault();
      const file = event.dataTransfer?.files?.[0];
      if (file !== undefined) void handleFile(file);
    },
    [handleFile],
  );

  const cancel = useCallback(() => {
    runner.current?.cancel();
    setPhase('canceled');
    setProgress(null);
    setLastInput(null);
  }, []);

  const discard = useCallback(() => {
    runner.current?.cancel();
    reset();
    setSourceName(null);
    setLastInput(null);
    setPhase('idle');
  }, [reset]);

  const retry = useCallback(() => {
    if (lastInput !== null) begin(lastInput);
  }, [begin, lastInput]);

  const save = useCallback(async () => {
    if (archive === null) return;
    const picker = (window as SaveFilePickerWindow).showSaveFilePicker;
    if (picker !== undefined) {
      try {
        const handle = await picker({
          suggestedName: archive.name,
          types: [{ description: 'ZIP', accept: { 'application/zip': ['.zip'] } }],
        });
        const writable = await handle.createWritable();
        await writable.write(archive.blob);
        await writable.close();
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        // Fall through to the download path when the picker is unavailable.
      }
    }
    const url = URL.createObjectURL(archive.blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = archive.name;
    anchor.rel = 'noopener';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }, [archive]);

  const busy = phase === 'converting' || phase === 'probing';
  // Without a runner there is nothing to convert with, so the picker stays shut.
  const canChoose = phase !== 'booting' && !runnerUnavailable;
  const stageLabel = progress === null ? t('preparing') : STAGE_TEXT[progress.stage][language];
  const percent =
    progress === null || progress.total === 0
      ? 0
      : Math.min(100, Math.round((progress.done / progress.total) * 100));

  return (
    <div class="app">
      <header class="app__header">
        <h1>{t('title')}</h1>
        <button
          type="button"
          class="button button--ghost"
          onClick={() => setLanguage(language === 'ja' ? 'en' : 'ja')}
          lang={language === 'ja' ? 'en' : 'ja'}
        >
          {t('languageToggle')}
        </button>
      </header>

      <p class={`badge badge--${phase === 'booting' ? 'pending' : 'ready'}`} role="status">
        {phase === 'booting' ? t('preparing') : t('ready')}
      </p>

      {runnerKind === 'main-thread' && (
        <p class="panel badge--warn" role="status" data-testid="runner-kind">
          {x('mainThread')}
        </p>
      )}

      <section class="picker" aria-labelledby="picker-title">
        <h2 id="picker-title">{x('chooseFile')}</h2>
        <div
          class="dropzone"
          onDragOver={(event) => event.preventDefault()}
          onDrop={onDrop}
          data-testid="dropzone"
        >
          <p>{x('dropzone')}</p>
          <input
            ref={fileInput}
            id="mfa-file"
            class="visually-hidden"
            type="file"
            accept=".mfa,.json,application/json"
            disabled={!canChoose || busy}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file !== undefined) void handleFile(file);
              event.currentTarget.value = '';
            }}
          />
          <label class="button" for="mfa-file" aria-disabled={!canChoose || busy}>
            {t('selectFile')}
          </label>
          <button
            type="button"
            class="button"
            disabled={!canChoose || busy}
            onClick={() => begin({ kind: 'demo-json', name: 'demo-project.json', text: DEMO_TEXT })}
          >
            {x('runDemo')}
          </button>
        </div>
        <p class="hint">{x('demoNote')}</p>
        <p class="hint">{x('mfaNote')}</p>
      </section>

      {busy && (
        <section class="panel" aria-live="polite">
          <div class="row">
            <span>{t('progress')}</span>
            <span data-testid="stage">{stageLabel}</span>
            <button type="button" class="button button--ghost" onClick={cancel}>
              {t('cancel')}
            </button>
          </div>
          <div
            class="progressbar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            aria-label={t('progress')}
          >
            <span class="progressbar__fill" style={{ width: `${percent}%` }} />
          </div>
          <p class="hint">
            {progress === null
              ? ''
              : `${stageLabel}: ${progress.done} / ${progress.total === 0 ? '?' : progress.total}`}
          </p>
        </section>
      )}

      <p class="visually-hidden" role="status" data-testid="phase">
        {phase}
      </p>

      {phase === 'canceled' && <p class="panel">{x('canceled')}</p>}

      {runnerUnavailable && (
        <p class="panel panel--error" role="alert">
          {x('runnerUnavailable')}
        </p>
      )}

      {sourceName !== null && (
        <section class="panel">
          <h2>{t('inventory')}</h2>
          <p class="row">
            <span class="mono" data-testid="source-name">
              {sourceName}
            </span>
            {demo && <span class="badge badge--demo">{x('demoBadge')}</span>}
            {partial && <span class="badge badge--warn" data-testid="partial">{x('partialBadge')}</span>}
            {phase === 'done' && !partial && (
              <span class="badge badge--warn">{x('unverifiedBadge')}</span>
            )}
          </p>
          {counts !== null && (
            <p data-testid="counts">{interpolateCounts(x('counts'), counts)}</p>
          )}
          {profile !== null && (
            <dl class="facts" data-testid="profile">
              <dt>{x('profile')}</dt>
              <dd>
                {`editor=${profile.editorVersion}.${profile.editorBuild} version=${profile.version}.${profile.subVersion} language=${profile.language} frames=${profile.frames} layers=${profile.layers} images=${profile.images} events=${profile.events} globalEvents=${profile.globalEvents} stage=${profile.stage} unread=${profile.unparsedBytes}B`}
              </dd>
            </dl>
          )}
        </section>
      )}

      {previewUrl !== null && (
        <section class="panel">
          <h2>{t('preview')}</h2>
          <img class="preview" src={previewUrl} alt={t('preview')} data-testid="preview" />
          <p class="hint">{t('unverified')}</p>
        </section>
      )}
      {phase === 'done' && previewUrl === null && (
        <section class="panel">
          <h2>{t('preview')}</h2>
          <p class="hint" data-testid="no-preview">
            {x('noPreview')}
          </p>
        </section>
      )}

      <section class="panel">
        <h2>
          {t('issues')} ({issues.length})
        </h2>
        {issues.length === 0 ? (
          <p>{t('noIssues')}</p>
        ) : (
          <ul class="issues" data-testid="issues">
            {issues.map((entry, index) => (
              <li key={`${entry.code}-${index}`} class={`issue issue--${entry.severity}`}>
                <span class="mono">{entry.code}</span>
                <span>{issueText(entry, language)}</span>
                {entry.sourceId !== undefined && <span class="mono hint">{entry.sourceId}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>

      {phase === 'done' && archive !== null && (
        <section class="panel actions">
          <button type="button" class="button" onClick={() => void save()} data-testid="save">
            {t('save')}
          </button>
          <button type="button" class="button button--ghost" onClick={discard}>
            {t('discard')}
          </button>
          <p class="hint">{x('saveHint')}</p>
        </section>
      )}

      {phase === 'failed' && (
        <section class="panel actions">
          {runnerUnavailable ? (
            <button
              type="button"
              class="button"
              onClick={() => {
                window.location.reload();
              }}
            >
              {x('retry')}
            </button>
          ) : (
            <>
              {lastInput !== null && (
                <button type="button" class="button" onClick={retry} data-testid="retry">
                  {x('retry')}
                </button>
              )}
              <button type="button" class="button button--ghost" onClick={discard}>
                {t('discard')}
              </button>
            </>
          )}
        </section>
      )}

      <footer class="app__footer">
        <p class="hint">
          {language === 'ja'
            ? '入力とログは端末の外へ送りません。初期ロード後はすべてオフラインで動作します。'
            : 'Input and logs never leave the device. Everything runs offline after the first load.'}
        </p>
        <p class="hint">
          {Object.keys(ISSUE_TEXT).length} diagnostic codes /{' '}
          {language === 'ja' ? '中間データ schemaVersion 1' : 'IR schemaVersion 1'}
        </p>
      </footer>
    </div>
  );
}
