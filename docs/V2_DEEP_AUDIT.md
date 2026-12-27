# fc-format V2 Deep Audit (Grammar + Feature Preservation)

Mục tiêu tài liệu: làm chuẩn đầu vào cho `fc-format V2` theo hướng B (big-bang chuẩn hóa kiểu compiler/toolchain v2) nhưng không mất nội dung/tính năng.

- Ngày audit: 2026-04-06
- Nguồn ngữ pháp chính: `docs/GRAMMAR.md` (canonical)
- Evidence ngữ pháp mới: A6 = `craftlandstudio.ffugclanguage-1.12.0` (`dist/server_syntax.js`, `dist/server_semantic.js`, `syntaxes/ffugclanguage.tmLanguage.json`, `language-configuration.json`, `snippets/ffugclanguage.json`)
- Baseline cũ trong code: `grammar/baseline.json` = `ffugclanguage 1.11.1` SHA `637270...` parserRuleCount 124 (drift)

## 0. Kết luận điều hành

- **Grammar drift đã xác nhận (OB56/1.12.0):** `switch/case/default` có trong A6 parser; default param function signature (`parameterWithOutDecl` có `= basicLit`) có trong A6 parser.
- **Code fc-format đang lệch:** parser reject `switch` cứng (`src/syntax/parser.mjs`), `readParameters()` chưa hỗ trợ default (`src/syntax/types.mjs`), baseline/oracle/lexicon/messages còn pin 1.11.x.
- **Rủi ro V2 lớn nhất không phải chỉ syntax:** là mất feature ngoài formatter (linter CLI, VSCode providers/commands, symbols/indexer, graphify, cache/config/ignore/range-format).
- **Hướng B hợp lý** nếu chia increment có gate và có feature-preservation matrix + test matrix theo section.

## 1. Feature Inventory (must-preserve)

| Nhóm | Capability hiện có (evidence) | V2 phải giữ |
|---|---|---|
| Formatter CLI (`bin/fcfmt.mjs`,`src/cli.mjs`) | format stdout, `--check`, `--diff`, `--write`, `--stdin-filepath`, `--explain-config`, `--init`, `--config`, `--cache*` | Giữ nguyên flags/modes/exit codes |
| Config | `.fcfmt.json`, `.editorconfig` mapping, overrides, ignore, precedence, `config-registry` là SOT (`src/config*.mjs`) | Giữ precedence + schema + explain-config |
| Formatter engine | lexer/parser/printer/doc/render, imports sort, alignment, logical-chain, pragmas, EOL/final newline | Không đổi semantics; idempotent |
| Range format | VSCode range formatting provider + diff/hunk slicing (`extension/src/extension.cjs`, `src/diff.mjs`) | Giữ selection formatting |
| Linter CLI (`bin/fclint.mjs`) | `--format stylish|json`, `--max-warnings`, `--config`, `--baseline`, `--baseline-update`, exit code contract | Giữ CLI contract + baseline behavior |
| Lint engine | `src/lint/*`, `registry/lint-rules.json` | Giữ rules + severity/config |
| VSCode commands | formatDocument/formatSelection/organizeImports/preview/explainConfig | Giữ command IDs/titles |
| VSCode providers | formatting, rangeFormatting, code actions, document symbol, completion, document link, folding, workspace symbol, preview content provider | Giữ registrations + behavior |
| Symbols/indexer | completions/definition/folding/links/signatureHelp/workspaceSymbols/index cache (`src/symbols/indexer.mjs`) | Giữ API + kết quả tối thiểu tương đương |
| Graphify | `src/graphify/*`, `scripts/graphify/*` | Giữ query/graph scripts |
| Probes/scripts | probe grammar/compiler, gen config artifacts, build extension, bench, audit rollout | Giữ scripts, cập nhật baseline |
| Cache | `src/cache.mjs`, `--cache*` | Giữ cache invalidation semantics |

**Ghi chú:** VSCode hiện có workspace symbol provider (liên quan Ctrl+T), completion, folding, links, preview; indexer có cả definition/signatureHelp APIs. V2 không được bỏ các provider/command IDs.

## 2. Deep Audit theo GRAMMAR.md (section/subsection)

### §1 Provenance & verification
- **Evidence A6:** ruleNames có `switchStmt`,`switchClause`; contexts `SwitchStmtContext`,`SwitchClauseContext`; parser `parameterWithOutDecl` có default; `declareGraph` có optional STATIC.
- **Drift (D):** code baseline pin 1.11.1/124; lexicon/oracle/messages pin 1.11.0.
- **Hypothesis:** chỉ refresh hash là chưa đủ; cần rà rule count/families/fixtures/loader.
- **Tests:** `probe:grammar` pass với baseline mới; oracle load OK; rule-families cover đủ ruleNames.

### §2 Lexical grammar
- **§2.1-2.3:** giữ token categories/EOS/trivia model. **P/A1**.
- **§2.4 Keywords (P/A6):** có `switch,case,default,...` và các keyword khác. `switch/case/default` là keyword reserved. 
  - Evidence: ruleNames + Switch* contexts + tmLanguage/snippets/config.
  - Drift: parser message nói 1.11.0.
  - Tests: keyword-as-identifier reject; switch/case/default tokenization.
- **§2.5 Operators (P/A1):** longest-first; `<< >>` split tokens; `>>=` `<<=` single.
  - Tests: `>>` generic close vs shift context; `>=` không bị tách.
- **§2.6 Punctuators:** ổn.
- **§2.7 Identifiers/EOS (P/C):** `NLSEMI`; qualifiedIdent single token.
  - Tests: dotted alias reject; newline termination cases.
- **§2.8-2.13 Literals (P/C, partial S):** basicLit parser A6 = `nil|bool|int|string|float|colorV|vectorV`.
  - Hypothesis: rune token có thể tồn tại lexical nhưng không nằm basicLit alt đã trích; cần probe.
  - Tests: color hex, raw string, vector in basicLit position, rune literal position.

### §3 File forms
- **§3.1 graphFile/sourceFile (P):** `GraphFileContext=graphDecl,eos,EOF,importDecl`; `GraphDeclContext=GRAPH,graphBlock,IDENTIFIER,eos,decoratorForGraph,STATIC`.
  - Tests: import+graph; static graph; decorators; empty graph `{}`.
- **§3.2 headerFile:** `headerFile/headerDecl` có trong ruleNames.
  - Tests: define/alias/enum/tuple/component/func/event in header.
- **§3.3 imports (P):** `ImportFileContext=IMPORT,AS,string_,qualifiedIdent`; `ImportPartFileContext=IMPORT,FROM,IDENTIFIER,string_,AS,qualifiedIdent`.
  - Tests: library alias required; script alias optional; dotted alias reject; import sort/group idempotent.

### §4 Declarations & decorators
- **§4.1 Decorators (P):** có custom/accept/element/bridging/combine/readonly wrappers.
  - Evidence: `DecoratorElementDeclContext=L_BRACKET,ELEMENT,domainType,R_BRACKET`.
  - Tests: `[platform_*]`, `[accept ...]`, `[element T]`, `[bridging]`, `[combine A,B]`, `[readonly]`.
- **§4.2 define (P):** `DefineTypeHeader` + `DefineFuncPointType`.
  - Evidence: `DefineFuncPointTypeContext=DEFINE,type_,COLON,anonFuncHeaderDecl,eos`.
  - Tests: `define MyType:int`; `define Cb: func(x int) int`.
- **§4.3 alias (P/C):** aliasStmt supports `&|` type ops.
  - Tests: `alias A = B | C`, `alias E = entity<Player> & Transform`.
- **§4.4 enum (P):** enum + element decorator accepted.
  - Tests: explicit value, negative value, trailing comments, `[element int]`.
- **§4.5 tuple (P/C):** tupleBlock with fields/defaults.
  - Tests: positional/no-default, defaults nil/composite.
- **§4.6 component (P/C):** component fields/nested blocks/readonly.
  - Tests: abstract/readonly/nested/default.
- **§4.7 func/anon func (P):** func/anonFunc/signature/result/async.
  - Evidence: LocalVarDecl/FuncPointModify allow anonFuncDecl.
  - Tests: async no result (rule), anon func assign/init, func pointer type.
- **§4.8 event (P):** `EventListenHeaderDeclContext=EVENT,qualifiedIdent,parameters,DOT` (optional domain qualifiedIdent before DOT by parser shape).
  - Tests: `event Name()`, `event Domain.Name()`, dotted qualified names.
- **§4.9 graph/declare graph (P):** `DeclareGraphContext=DECLARE,optional STATIC,GRAPH,IDENTIFIER,declareGraphBlock`; `GraphDeclContext` optional STATIC.
  - Tests: `declare graph`, `declare static graph`, static graph decl.

### §5 Graph body
- **P/C:** `GraphBlockContext=L_CURLY,graphElementList,R_CURLY`; graphElementList contains field/property/funcDecl/eventDecl.
  - Tests: mixed fields/events/funcs; decorator on field; no decorator on event listener body.

### §6 Signatures & parameters
- **§6.1 signature (P):** signature uses paramsWithOut+result.
- **§6.2 parameters/parameterDecl (P):** `ParameterDeclContext=qualifiedIdent,domainType` only.
- **§6.3 parametersWithOut/parameterWithOutDecl (P, D in fc-format):** `ParameterWithOutDeclContext=qualifiedIdent,domainType,ASSIGN?,outVar?,basicLit?`; parser adds optional outVar then name/type then optional default basicLit.
  - Drift: `src/syntax/types.mjs readParameters()` lacks default.
  - Hypotheses to probe: default order constraints; out+default semantics; allowed default types beyond basicLit in compiler.
  - Tests: `func(a int=0)`, multiple defaults, default with vector/color/string/nil/bool, out var still works.
- **§6.4 result (P/C):** return type after params.
- **§6.5 outVarArgExpr (P):** `OutVarArgExprContext=outVar,qualifiedIdent`; `FuncCallStatement` includes outVarArgExpr.
  - Tests: call with `out var x`.

### §7 Statements
- **§7.1 return (P):** `ReturnStmtContext=RETURN,expression`.
- **§7.2 break/continue (P):** present.
- **§7.3 expressionStmt (P):** parser allows expression or `(expression)`.
  - Tests: bare call expr stmt; paren expr stmt.
- **§7.4 funcCallStatement (P):** `FuncCallStatementContext=L_PAREN,R_PAREN,expression,COMMA,START,WAIT,outVarArgExpr`.
  - Tests: bare/wait/start/out args/multiline trailing-comma rule.
- **§7.5 localVarDecl (P):** `LocalVarDeclContext=VAR,qualifiedIdent,ASSIGN,domainType,expression,anonFuncDecl`.
  - Tests: typed/untyped, anon func init.
- **§7.6 assign/self-mod/funcPoint (P):** `VarModifyContext` has assign ops; `VarSelfModifyContext` has ++/--; `FuncPointModifyContext` has expression + ASSIGN + anonFuncDecl.
  - Tests: compound assigns, `i++`, func point assign.
- **§7.7 if (P/C):** `IfStmtContext=ifBranchStmt,elseIfBranchStmt,elseBranchStmt`.
  - Tests: if/else if/else, no newline before else legality.
- **§7.8 for (P):** `ForStmtContext=FOR,forExpressionStmt,codeBlock`; `ForClauseContext=ASSIGN,COMMA,qualifiedIdent,expression`; `RangeClauseContext=COMMA,IN,qualifiedIdent,expression`.
  - Tests: 3-part for, range for, paren range header preserve/canonical.
- **§7.9 while (P):** `WhileStmtContext=WHILE,codeBlock,expressionStmt`.
- **§7.10 switch (P, D in fc-format):** see §0/§6? (A6 confirmed). 
  - Tests: case/default/empty body/multi clause/nested switch; reject malformed case.

### §8 Expressions
- **§8.1 precedence (P/C):** giữ bảng hiện tại; cần thêm switch subject interaction không đặc biệt.
- **§8.2 primary/operand (P):** includes typeof, literals, listV/tupleV/mapV/locStrV, qualifiedIdent.
- **§8.3 index (P):** index uses brackets.
- **§8.4 call args (P):** call/start/wait/outVarArgExpr.
- **§8.5 typeof (P):** `typeofExpr` in ruleNames.
- **§8.6 cast (P/C):** `as` precedence per grammar.
  - Tests: `a+b as float`, `value as Type`.

### §9 Types
- **§9.1 type forms (P):** `Type_Context=typeReservedWord,typeNotReservedWord,anonFuncHeaderDecl`; `DomainTypeContext=type_,qualifiedIdent,DOT`.
- **§9.2 generic (P/C):** List/Map/entity.
- **§9.3 function-point type (P):** anon func header in type.
- **§9.4 alias type ops (P/C):** `&|`.
  - Tests: nested generics, dotted domain type, func pointer type.

### §10 Literals/composites
- **§10.1 composites (P):** listV/mapV/tupleV/locStrV/vectorV exist.
  - Tests: flat/multiline, trailing comma rules, nested composites.
- **§10.2 basicLit (P with caveat):** A6 basicLit includes vectorV, excludes rune in observed alt.
  - Hypothesis S: rune may be handled elsewhere; verify before claiming unsupported.
  - Tests: all basicLit forms in default param and expressions.
- **§10.3 non-brace enclosures:** paren/index/decorator.

### §11 Ambiguity resolutions
- Keep V7/V1/out-var/generic-vs-compare rules.
- Add test matrix for every ambiguity (false-positive focused).

### §12 Layout contract
- Preserve formatter invariants: K&R blocks, import grouping, call/composite wrapping, idempotent, EOL/BOM/final newline.
- V2 must not regress range formatting behavior.

## 3. V2 Migration Plan (Hướng B, có gate)

### Phase 0 — Baseline freeze (không đổi behavior ngữ pháp lớn)
- Refresh `grammar/baseline.json` từ extension 1.12.0 thật (hash/ruleCount/ruleNames/entry).
- Regen lexicon (`scripts/gen-lexicon.mjs`) + rà rule-families/fixtures/oracle loader.
- Gom version grammar string về baseline/constant.
- Gate: `npm run probe:grammar` + grammar tests hiện có.

### Phase 1 — Section-mapped test matrix
- Tạo matrix test theo § (ít nhất cho §3,§4,§6,§7,§8,§9,§10,§11,§12).
- Mỗi mục: core/edge/false-positive/idempotent (+ range-format khi cần).
- Gate: tests mới đỏ đúng chỗ cho feature thiếu.

### Phase 2 — OB56 syntax unblock
- Implement `switch/case/default` (parser/printer/symbols/lint impacts).
- Implement default param `= basicLit` trong `readParameters`/printer.
- Verify `declare static graph`, event dotted name, expressionStmt paren, anonFunc init/funcPointModify.
- Gate: section tests xanh.

### Phase 3 — Feature-preservation hardening
- Rà symbols/indexer (completion/definition/signature/folding/links/workspace symbols) với syntax mới.
- Rà lint rules cho node kinds mới.
- Rà VSCode extension commands/providers/settings.
- Gate: extension tests + lint tests + CLI tests.

### Phase 4 — Docs/probe cleanup
- Cập nhật GRAMMAR.md evidence từ parser/stock probe.
- Bỏ hardcode counts/version drift.
- Cập nhật CHANGELOG/README.

## 4. V2 Acceptance Criteria (điều kiện pass)

1. **No feature loss:** tất cả commands/providers/CLI modes/flags/settings hiện có vẫn hoạt động (inventory §1).
2. **Grammar:** switch + default param + audited A6 shapes pass matrix tests.
3. **Safety:** idempotent, token/comment identity, no semantic drift.
4. **Tooling:** `node scripts/test.mjs` pass; `config:check` pass khi đổi config; probes/baseline nhất quán.
5. **Docs:** GRAMMAR.md canonical có evidence/status; AGENTS/docs index/history rõ ràng.
6. **Không claim xanh nếu chưa chạy lệnh.**

## 5. Evidence đã chạy trong audit này

```text
# Feature/provider inventory
rg -n "register...Provider|registerCommand" extension/src/extension.cjs
cat extension/package.json
rg -n "export function" src/symbols/indexer.mjs

# OB56 drift evidence
rg -n "switchStmt|switchClause|SwitchStmt|SwitchClause" src tests  # no switch impl
rg -n "\\bswitch\\b|\\bdefault\\b" src/syntax/parser.mjs            # parser rejects switch
rg -n "defaultValue|parameterDefault|paramDefault" src/syntax/types.mjs  # no default param

# A6 parser shape evidence (ffugclanguage 1.12.0)
python extract rule context methods -> shows Switch/Param/DeclareGraph/For/If/Call/LocalVar/BasicLit shapes
```

## 6. Remaining gaps (cần làm tiếp)

- Bổ sung evidence block trực tiếp vào từng subsection còn lại trong `docs/GRAMMAR.md` (map §1.4 đã có, nhưng chưa đủ block chi tiết cho mọi subsection).
- Chạy probe/baseline refresh thực tế với extension 1.12.0 (cần command run + artifact update).
- Viết section-mapped tests trước khi code V2.
