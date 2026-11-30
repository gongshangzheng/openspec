## 1. Pi 宿主适配器实现与注册

- [x] 1.1 在 `src/integrations/pi/adapter.ts` 与 `src/integrations/pi/index.ts` 实现 `piHostAdapter`（`id: 'pi'`、`toolIds: ['pi']`），使用受管头注释保护用户自管文件，并通过 `path.join` 与 `context.view`/`context.ops` 支持干跑及跨平台路径。
- [x] 1.2 实现可移植、零外部运行期依赖的 `.pi/extensions/openspec.ts` 模板生成，通过 `OPENSPEC_BIN || 'openspec'` 与可选 JSON 数组 `OPENSPEC_CLI_ARGS` 直接注册 `openspec_task_list`、`openspec_task_show`、`openspec_task_next`、`openspec_task_ready`、`openspec_task_mutate` 和 `openspec_validate`，无人工确认提示且严格遵守 `openspec-org` 边界。
- [x] 1.3 在 `src/core/host-adapters/registry.ts` 中将 `piHostAdapter` 注册到 `DEFAULT_HOST_ADAPTERS`。

## 2. 自动化测试与跨平台验证

- [x] 2.1 在 `test/integrations/pi/pi-adapter.test.ts` 编写覆盖 `init --tools pi`、`update`、`update --dry-run`、配置开关停用、用户自管文件保护、`store:` 指针解析、零全局配置写入、以及对已构建 CLI 的端到端工具执行测试（直接变更、可选 `preview`、过期 `previewHash` 拒绝、结构化错误透传、`--store` 与 Windows/POSIX 路径拼接校验）。
- [x] 2.2 运行 `node build.js`、`./node_modules/.bin/eslint src/`、相关 Vitest 测试集（含 `test/integrations/pi/`、`test/core/host-adapters/`、`test/core/init.test.ts`、`test/core/update.test.ts`、`test/core/update-dry-run.property.test.ts`）、`node bin/openspec.js validate add-pi-host-adapter --strict` 与 `git diff --check`，并确保 Windows CI 路径行为同步在测试中覆盖。
