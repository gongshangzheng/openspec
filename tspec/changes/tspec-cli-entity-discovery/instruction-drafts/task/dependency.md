---
description: 查看前置关系、调整依赖，或反查哪些任务正在等待当前任务。
---

`tspec task dependency list train-model --change audio-attention` 列出直接声明。加 `--expand` 查看标签成员，或用 `--reverse` 查找引用当前任务的任务和来源。

用 `add` 追加、`remove` 移除、`set` 整组替换。明确清空时用 `set train-model --clear --change audio-attention`。短名和 `task:<slug>` 指向任务，`id:<uuid>` 可用已有身份，`tag:<slug>` 表示始终动态的标签集合。

完整示例见 `tspec instructions task.dependency.example1 --content`。
