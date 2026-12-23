---
description: 将一个叶任务拆成子树，保留交付身份和历史。
---

选择未执行或已确认停止并回到 TODO 的叶任务。按创建协议给出至少两个工作子项，使用 `--input` 或 `--input-file`。例如：

```sh
parts='[{"slug":"prepare-data","title":"准备数据"},{"slug":"training","title":"训练","dependsOn":["prepare-data"]}]'
tspec task split train-model --change audio-attention --input "$parts" --preview
```

核对预览，把返回的确认哈希保存为 shell 变量 `previewHash`，再确认同一请求：

```sh
tspec task split train-model --change audio-attention --input "$parts" --preview-hash "$previewHash"
```

原任务保留 ID、短名、标签、依赖和历史。工作子项另行声明派发范围。若原任务有 Criteria，工具另建验收叶承接标准，等待所有工作子项有效关闭后重新验收。
