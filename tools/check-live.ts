/**
 * Checks a deployed URL, not a local build.
 *
 * The first deployment of this project served the repository root, so the page
 * was blank and the CSP was missing. These checks fail loudly for exactly that
 * mistake: the HTML must reference built assets, the CSP must be present, and
 * the referenced script must actually load.
 *
 * Usage: node tools/check-live.ts [https://cf25-godot-converter.pages.dev/]
 */

export {};

const DEFAULT_URL = 'https://cf25-godot-converter.pages.dev/';
const target = process.argv[2] ?? process.env['CF25_LIVE_URL'] ?? DEFAULT_URL;

const problems: string[] = [];

function note(message: string): void {
  console.log(`  ${message}`);
}

const response = await fetch(target, { redirect: 'follow' }).catch((error: unknown) => {
  console.error(`could not reach ${target}: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
});

console.log(`GET ${target} -> ${response.status}`);
const csp = response.headers.get('content-security-policy') ?? '';
if (response.status !== 200) problems.push(`expected 200, got ${response.status}`);
if (!csp.includes("connect-src 'none'")) problems.push("missing Content-Security-Policy with connect-src 'none'");
else note('CSP present with connect-src none');
if (response.headers.get('x-content-type-options') !== 'nosniff') problems.push('missing X-Content-Type-Options: nosniff');

const html = await response.text();
if (/["']\/src\//.test(html)) problems.push('HTML references /src/: the repository root is being served, not dist/');
else note('HTML references built assets');

const scriptMatch = /<script[^>]+src="([^"]+)"/.exec(html);
if (scriptMatch === null) {
  problems.push('no script tag found in the HTML');
} else {
  const scriptUrl = new URL(scriptMatch[1] ?? '', target).href;
  const script = await fetch(scriptUrl);
  if (!script.ok) problems.push(`bundle did not load: ${scriptUrl} -> ${script.status}`);
  else note(`bundle loads (${script.status}, ${(await script.text()).length} bytes)`);
}

const guardMatch = /<script[^>]+src="([^"]*boot-guard\.js)"[^>]*>/.exec(html);
if (guardMatch === null) problems.push('the boot watchdog script is not referenced');
else {
  const guardUrl = new URL(guardMatch[1] ?? '', target).href;
  const guard = await fetch(guardUrl);
  if (!guard.ok) problems.push(`boot watchdog did not load: ${guardUrl} -> ${guard.status}`);
  else note('boot watchdog loads');
}

if (problems.length > 0) {
  console.error('\nlive site is not healthy:');
  for (const problem of problems) console.error(` - ${problem}`);
  process.exit(1);
}

console.log('live site looks healthy');