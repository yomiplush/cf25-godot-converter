import { Component, type ComponentChildren } from 'preact';

interface Props {
  readonly children: ComponentChildren;
}

interface State {
  readonly error: Error | null;
}

/**
 * Last line of defence inside the application chunk: a render error shows a
 * diagnostic panel instead of an empty page. The boot watchdog in `src/boot`
 * covers the case where this chunk never runs at all.
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  override componentDidCatch(error: Error): void {
    this.setState({ error });
  }

  override render(): ComponentChildren {
    const { error } = this.state;
    if (error === null) return this.props.children;

    return (
      <section class="panel panel--error" role="alert" style="margin:32px auto;max-width:640px">
        <h1>アプリの描画に失敗しました / The interface failed to render</h1>
        <p class="mono">
          {error.name}: {error.message}
        </p>
        <p class="hint">
          再読み込みしても直らない場合は、配信物（dist）が配信されているかを確認してください。
        </p>
        <button
          type="button"
          class="button"
          onClick={() => {
            window.location.reload();
          }}
        >
          再読み込み / Reload
        </button>
      </section>
    );
  }
}