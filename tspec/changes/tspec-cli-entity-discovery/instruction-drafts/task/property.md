---
description: 查看或调整一个 Task 的派发参数。
---

`task property list` 只返回所选任务中已声明的派发字段。指定键时只返回请求的字段。用 `set` 更新对象中列出的字段，用 `unset` 移除指定字段。

```sh
tspec task property list train-model --change audio-attention fork worktree
tspec task property set train-model --change audio-attention --input '{"fork":"blue-fox","worktree":"new"}'
tspec task property unset train-model --change audio-attention fork
```

`to` 和 `fork` 互斥。字段类型及选项见 `torcho instructions dispatch-targets --content`。修改只影响后续派发；权限与写域由 Core 在实际派发时判断。任务身份、状态、依赖和本次并写确认各有自己的入口。
