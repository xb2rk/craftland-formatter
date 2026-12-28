# FC LSP

`fc-lsp` is a minimal stdio LSP server for `.fcg` / `.fcc` (0 runtime dependencies).

## Start

```bash
node ./bin/fc-lsp.mjs --stdio
# or
fc-lsp --stdio
```

## Profiles / capability gates

Safe by default (avoids conflicts with the official Craftland extension):

- enabled: `formatting`, `rangeFormatting`, `diagnostics`, `codeAction`, `documentSymbol`, `foldingRange`, `documentLink`, `workspaceSymbol`
- disabled: `completion`, `definition`, `hover`, `signatureHelp`, `references`, `rename`

Profiles:

- `--profile=safe` (default)
- `--profile=nvim` enables `definition,hover,completion,signatureHelp,workspaceSymbol` (references/rename remain off)
- `--profile=full` enables all capabilities, but `references/rename` are fail-closed when ambiguous

Flags:

```bash
fc-lsp --stdio --profile=nvim
fc-lsp --stdio --profile=nvim --disable=completion
fc-lsp --stdio --enable=definition,hover --disable=references,rename
```

## Workspace config

Default config file (if present): `.fc-lsp.json` in cwd.

```json
{
  "profile": "nvim",
  "capabilities": {
    "hover": true,
    "completion": false,
    "references": false,
    "rename": false
  }
}
```

Explicit path:

```bash
fc-lsp --stdio --config=./.fc-lsp.json
```

## Neovim (example)

Using `vim.lsp.start` / lspconfig-style settings:

```lua
vim.api.nvim_create_autocmd('FileType', {
  pattern = { 'fcg', 'fcc' },
  callback = function()
    vim.lsp.start({
      name = 'fc-lsp',
      cmd = { 'node', 'C:/path/to/craftland-formatter/bin/fc-lsp.mjs', '--stdio', '--profile=nvim' },
      root_dir = vim.fs.root(0, { '.fcfmt.json', '.fc-lsp.json', '.git' }),
    })
  end,
})
```

Notes:
- `references`/`rename` are intentionally conservative (fail-closed when target is ambiguous or not a safe cross-file `Alias.Member` case).
- Use `--profile=safe` when running alongside another FC language server.

## Helix (example)

```toml
[language-server.fc-lsp]
command = "node"
args = ["C:/path/to/craftland-formatter/bin/fc-lsp.mjs", "--stdio", "--profile=nvim"]

[[language]]
name = "fcg"
language-servers = ["fc-lsp"]
file-types = ["fcg", "fcc"]
```

(Adjust the language/file-type wiring to your local Helix setup.)