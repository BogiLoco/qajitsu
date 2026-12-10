// Signs the self-test's browser into the console under test (ADR-0020, decision 5): a one-time sign-in link made in
// the console's QAJitsu home, opened once; its session cookie is printed for the browser. The token never leaves
// this process and the cookie is a runtime secret the runner masks.

const home = process.env.QAJITSU_PASSWORD;
if (!home) throw new Error("CONSOLE_SELFTEST_HOME is not set");
const signin = await import(new URL("../../../../packages/cli/dist/console/signin.js", import.meta.url).href);
const info = await signin.readConsoleInfo(home);
if (!info) throw new Error("no console runs for that QAJitsu home");
const token = await signin.createSigninToken(home, new Date(), info);
const res = await fetch(signin.signinUrl(info, token), { redirect: "manual" });
const set = res.headers.get("set-cookie") ?? "";
const [pair = ""] = set.split(";");
const eq = pair.indexOf("=");
if (res.status !== 303 || eq < 1) throw new Error(`sign-in answered ${res.status}`);
process.stdout.write(
  JSON.stringify({
    headers: {},
    cookies: [
      {
        name: pair.slice(0, eq),
        value: pair.slice(eq + 1),
        path: `${info.prefix}/`,
        httpOnly: true,
        sameSite: "Strict",
      },
    ],
  }),
);
