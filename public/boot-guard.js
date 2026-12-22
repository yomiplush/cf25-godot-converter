/*
 * Boot watchdog — plain JavaScript on purpose.
 *
 * This file is copied from public/ untouched, so it still runs when the
 * application bundle fails to load, throws while starting, or never renders the
 * interface. That failure mode once produced a black page in production.
 *
 * Rules for editing:
 *  - no imports, no build step, no framework;
 *  - only textContent, never innerHTML, for anything derived from an error;
 *  - keep it small: it downloads before the application does.
 */
(function () {
  'use strict';

  var BOOT_TIMEOUT_MS = 6000;
  var PANEL_ID = 'boot-guard';
  var problems = [];
  var panelShown = false;

  function describe(value) {
    if (value instanceof Error) return value.name + ': ' + value.message;
    if (typeof value === 'string') return value;
    try {
      return JSON.stringify(value);
    } catch (error) {
      return String(value);
    }
  }

  function appElement() {
    return document.getElementById('app');
  }

  function isBooted() {
    var app = appElement();
    return window.__cf25Booted === true || (app !== null && app.childElementCount > 0);
  }

  function removePanel() {
    var panel = document.getElementById(PANEL_ID);
    if (panel) panel.remove();
    panelShown = false;
  }

  function append(parent, tag, text, style) {
    var element = document.createElement(tag);
    element.textContent = text;
    if (style) element.style.cssText = style;
    parent.appendChild(element);
    return element;
  }

  function showPanel(reason) {
    if (panelShown) return;
    var app = appElement();
    if (app === null) return;
    panelShown = true;
    while (app.firstChild) app.removeChild(app.firstChild);

    var panel = document.createElement('section');
    panel.id = PANEL_ID;
    panel.setAttribute('role', 'alert');
    panel.style.cssText = [
      'max-width:640px',
      'margin:48px auto',
      'padding:20px',
      'border:1px solid #e07a7a',
      'border-radius:10px',
      'background:#171c26',
      'color:#e7ecf3',
      'font-family:system-ui,sans-serif',
      'line-height:1.6',
    ].join(';');

    append(panel, 'h1', 'アプリを起動できませんでした / The app could not start', 'font-size:1.1rem;margin:0 0 12px');
    append(panel, 'p', reason, 'margin:0 0 8px');
    append(
      panel,
      'p',
      '変換処理は開始していません。再読み込みしても直らない場合は、配信物（dist）ではなくリポジトリ直下が配信されていないか確認してください。',
      'margin:0 0 8px',
    );
    append(
      panel,
      'p',
      'Nothing was converted. If reloading does not help, check that the host serves the built dist/ output rather than the repository root.',
      'margin:0 0 12px;color:#9aa6b8',
    );

    if (problems.length > 0) {
      append(panel, 'p', '記録したエラー / Recorded errors', 'margin:0 0 4px;color:#9aa6b8');
      var list = document.createElement('ul');
      list.style.cssText = 'margin:0 0 12px;padding-left:20px';
      for (var index = 0; index < problems.length && index < 5; index += 1) {
        append(list, 'li', problems[index], 'font-family:ui-monospace,monospace;font-size:0.85rem');
      }
      panel.appendChild(list);
    }

    var reload = document.createElement('button');
    reload.type = 'button';
    reload.textContent = '再読み込み / Reload';
    reload.style.cssText =
      'padding:8px 14px;border-radius:8px;border:1px solid #7cc4a4;background:#7cc4a4;color:#0d1a14;font-weight:600;cursor:pointer';
    reload.addEventListener('click', function () {
      window.location.reload();
    });
    panel.appendChild(reload);

    app.appendChild(panel);
  }

  window.__cf25MarkBooted = function () {
    window.__cf25Booted = true;
    removePanel();
  };

  // Capture phase: a script or stylesheet that fails to load dispatches an
  // error event on the element, which does not bubble to window.
  window.addEventListener(
    'error',
    function (event) {
      var target = event.target;
      if (target && target !== window && (target.tagName === 'SCRIPT' || target.tagName === 'LINK')) {
        problems.push('failed to load ' + (target.src || target.href || 'a resource'));
        if (!isBooted()) {
          showPanel('アプリの読み込みに失敗しました / The application could not be loaded.');
        }
        return;
      }
      problems.push(describe(event.error || event.message));
      if (!isBooted()) showPanel('起動中にエラーが発生しました / An error occurred while starting.');
    },
    true,
  );

  window.addEventListener('unhandledrejection', function (event) {
    problems.push(describe(event.reason));
    if (!isBooted()) showPanel('起動中の処理が失敗しました / A start-up task failed.');
  });

  window.setTimeout(function () {
    if (!isBooted()) {
      showPanel('画面の初期化が完了しませんでした / The interface did not finish initialising.');
    }
  }, BOOT_TIMEOUT_MS);
})();