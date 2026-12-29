# AI Studio++ Shell Host (`deepseek-pp-shell-host`)

Native Messaging Shell MCP host installer for AI Studio++. The published package and CLI name `deepseek-pp-shell-host` is preserved for backward compatibility with existing installations and native host contracts.

Supported browsers: `chrome`, `chromium`, `edge`, and `firefox`.

```bash
# Chrome / Chromium / Edge (requires your extension ID)
npx deepseek-pp-shell-host install --browser chrome --extension-id <extension-id>
npx deepseek-pp-shell-host install --browser chromium --extension-id <extension-id>
npx deepseek-pp-shell-host install --browser edge --extension-id <extension-id>

# Firefox (uses the built-in gecko extension ID; --extension-id is not needed)
npx deepseek-pp-shell-host install --browser firefox
```

When working inside this repository, you can also run the local installer script directly:

```bash
npm run shell:install -- install --browser chrome --extension-id <extension-id>
npm run shell:install -- install --browser firefox
```

The installer writes the browser Native Messaging manifest, installs the Shell MCP host into the user's profile directory, and installs command-based OfficeCLI by default.

Useful commands:

```bash
npx deepseek-pp-shell-host status --browser <chrome|chromium|edge|firefox>
npx deepseek-pp-shell-host uninstall --browser <chrome|chromium|edge|firefox>
```
