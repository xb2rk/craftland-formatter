# Free Fire Craftland Code Formatter

[![VS Code](https://img.shields.io/badge/VS%20Code-%3E%3D%201.96-blue.svg)](https://code.visualstudio.com/)
[![Release](https://img.shields.io/badge/Release-v2.0.2-brightgreen.svg)](https://github.com/xb2rk/craftland-formatter/releases)
[![Tests](https://img.shields.io/badge/Tests-405%20Passed-success.svg)](tests/)
[![Dependencies](https://img.shields.io/badge/Dependencies-0%20(Pure%20.mjs)-orange.svg)](package.json)

Production-grade code formatter, static linter, and surgical range-formatting engine for Free Fire Craftland Code (`.fcg`, `.fcc`).

---

## Quick Start (VS Code)

### 1. Install Extension
Download `fc-format-vscode-2.0.2.vsix` from [Releases](https://github.com/xb2rk/craftland-formatter/releases/tag/v2.0.2) and install via:
**Extensions (`Ctrl+Shift+X`) → `...` menu → Install from VSIX...**

### 2. Enable Format on Save
Add to your VS Code `settings.json`:

```json
{
  "[ffugclanguage]": {
    "editor.defaultFormatter": "craftland-community.fc-format-vscode",
    "editor.formatOnSave": true
  }
}
```

### Shortcuts

| Action | Shortcut | Description |
|---|:---:|---|
| **Format Document** | `Shift+Alt+F` | Formats active buffer (whole file) |
| **Format Selection** | `Ctrl+K, Ctrl+F` | Surgically formats selected lines via Myers diff |
| **Organize Imports** | `Shift+Alt+O` | Groups and sorts imports canonically |

---

## Feature Showcase

### 1. Organize & Sort Imports (`Shift+Alt+O`)
Automatically classifies and sorts imports into canonical layers: Standard Libraries &rarr; Parent Modules (`../`) &rarr; Local Submodules (`./`).

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td>

```fcg
import "./UI/HUDController.fcg" as HUDController
import "../Data/ItemCatalog.fcg" as ItemCatalog
import "StdLibrary.fcc" as StdLibrary
import "EditorGenLib.fcc" as EditorGenLib
import "./Core/Combat.fcg" as Combat
import "../Systems/Inventory.fcg" as Inventory
```

</td>
<td>

```fcg
import "StdLibrary.fcc" as StdLibrary
import "EditorGenLib.fcc" as EditorGenLib

import "../Data/ItemCatalog.fcg" as ItemCatalog
import "../Systems/Inventory.fcg" as Inventory
import "./Core/Combat.fcg" as Combat
import "./UI/HUDController.fcg" as HUDController
```

</td>
</tr>
</table>

### 2. Declaration Alignment (Enum, Tuple, Graph Fields)
Aligns `=` in `enum`, and columns (`Name`, `Type`, `=`) in `tuple`, `component`, and `graph` declarations. Blank lines cleanly split alignment groups.

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td>

```fcc
enum EItemType {
  Normal = 0,
  RareRarity = 1,
  LegendaryEquipment = 2,
}

tuple PlantEntry {
  PlantId int = 0,
  DisplayName string = "Default",
  Level int = 1,
}
```

</td>
<td>

```fcc
enum EItemType {
  Normal             = 0,
  RareRarity         = 1,
  LegendaryEquipment = 2,
}

tuple PlantEntry {
  PlantId     int    = 0,
  DisplayName string = "Default",
  Level       int    = 1,
}
```

</td>
</tr>
</table>

### 3. Smart Collections & Map Colon Alignment
Aligns `:` into neat table-like vertical columns. Respects manual line breaks: multiline collections never collapse into a single line.

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td>

```fcg
ItemPrices Map<string, int> = {
  "wood": 10,
  "iron_ingot": 75,
  "golden_coin": 500,
  "diamond_gem": 2500,
}
```

</td>
<td>

```fcg
ItemPrices Map<string, int> = {
  "wood"       : 10,
  "iron_ingot" : 75,
  "golden_coin": 500,
  "diamond_gem": 2500,
}
```

</td>
</tr>
</table>

### 4. Multiline Calls & Argument Formatting
Transforms messy, irregular multiline arguments and operators into clean, consistently indented parameters with grammar-safe delimiters.

<table>
<tr><th>Before</th><th>After</th></tr>
<tr>
<td>

```fcg
var damage = CombatSystem.CalculateDamage(attacker,target,
    baseDamage+bonusDamage,  critRate * 2, true )
```

</td>
<td>

```fcg
var damage = CombatSystem.CalculateDamage(
  attacker,
  target,
  baseDamage + bonusDamage,
  critRate * 2,
  true)
```

</td>
</tr>
</table>

---

## Project Configuration (`.fcfmt.json`)

Place `.fcfmt.json` at your project root to enforce consistent team styles on Git:

```json
{
  "printWidth": 120,
  "indent": { "style": "space", "size": 2 },
  "alignment": {
    "enums": true,
    "fields": true,
    "collections": true
  },
  "imports": { "sort": true },
  "wrap": {
    "calls": "preserve",
    "parameters": "preserve",
    "collections": "auto"
  },
  "endOfLine": "preserve"
}
```

### Key Options Reference

| Option | Default | Options | Description |
|---|:---:|:---:|---|
| `printWidth` | `120` | `number` | Target maximum line length |
| `indent.size` | `2` | `number` | Number of spaces per indent level |
| `alignment.enums` | `true` | `boolean` | Column-align `=` in `.fcc` enums |
| `alignment.fields` | `true` | `boolean` | Column-align names, types, and `=` in tuples and graph fields |
| `alignment.collections` | `true` | `boolean` | Column-align `:` in maps and `=` in struct literals |
| `imports.sort` | `true` | `boolean` | Group and sort imports canonically |
| `wrap.calls` | `"preserve"` | `"preserve"`, `"auto"`, `"always"` | Preserve single-line calls or auto-reflow |
| `wrap.parameters` | `"preserve"` | `"preserve"`, `"auto"`, `"always"` | Preserve function and event parameter line breaks |
| `wrap.collections` | `"auto"` | `"auto"`, `"preserve"`, `"always"` | Keep multiline collections multiline; auto-wrap long flat lists |
| `endOfLine` | `"preserve"` | `"preserve"`, `"lf"`, `"crlf"` | Respect file line endings or enforce specific ending |

Full list of 20+ options: see [docs/CONFIG_REFERENCE.md](docs/CONFIG_REFERENCE.md).

---

## LSP (Neovim / Helix)

Minimal stdio LSP server (`fc-lsp`) is available for editor integration. It reuses the same formatter/lint/symbol core and is capability-gated (safe defaults to avoid conflicts with the official Craftland extension).

```bash
fc-lsp --stdio --profile=safe
fc-lsp --stdio --profile=nvim
```

See [`docs/LSP.md`](docs/LSP.md) for profiles, `.fc-lsp.json` config, and Neovim/Helix examples.

## CLI Quick Reference

The CLI is standalone with zero npm dependencies:

```sh
# Format files in-place
node bin/fcfmt.mjs --write "Assets/Scripts"

# Check formatting without writing (exit code 1 if unformatted)
node bin/fcfmt.mjs --check "Assets/Scripts"

# Print unified diff of proposed changes
node bin/fcfmt.mjs --check --diff "Assets/Scripts"

# High-speed formatting with disk cache
node bin/fcfmt.mjs --write --cache "Assets/Scripts"
```

---

## Development

```sh
# Run all 252 tests
npm test

# Build VS Code extension runtime
npm run build:extension

# Package VSIX
pwsh -NoProfile -File scripts/package-vsix.ps1 -Force
```

---

## License

MIT
