# AI Studio++ Shell Host

Native Messaging Shell MCP host installer for **AI Studio++**.

> **Package / CLI name note:** This official AI Studio++ Shell Host package is currently published on npm under the legacy package and binary name `deepseek-pp-shell-host` (see `package.json`) for backward compatibility.

## Install

```bash
npx deepseek-pp-shell-host install --browser chrome --extension-id <extension-id>
```

The installer writes the browser Native Messaging manifest, installs the AI Studio++ Shell MCP host into the user's profile directory, and installs command-based OfficeCLI by default.

## Useful Commands

```bash
npx deepseek-pp-shell-host status --browser chrome
npx deepseek-pp-shell-host uninstall --browser chrome
```
