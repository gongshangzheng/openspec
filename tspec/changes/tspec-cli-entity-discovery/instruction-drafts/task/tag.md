---
description: 管理任务的显式标签并按标签筛选任务树。
---

```sh
tspec task tag list prepare-gpu --change audio-attention
tspec task tag add prepare-gpu gpu environment --change audio-attention
tspec task tag remove prepare-gpu environment --change audio-attention
tspec task tag set prepare-gpu gpu --change audio-attention
tspec task tree --tag gpu --depth 3 --change audio-attention
```

清空用 `tspec task tag set prepare-gpu --clear --change audio-attention`。父任务的标签不自动传给子任务。依赖按当前成员计算，空标签不会放行。调整成员可能影响已开工或已完成的任务，见 `tspec instructions task.dependency.example1 --content`。
