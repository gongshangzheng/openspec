---
description: 用 GPU 准备任务演示动态依赖和冲突处理。
---

假设 `prepare-environment` 是训练子树之外的前置任务，已有 `gpu` 成员均已完成。先设置依赖，待训练开工后再尝试加入一个未完成的成员。

```sh
tspec task dependency set train-model prepare-environment tag:gpu --change audio-attention
tspec task dependency list train-model --expand --change audio-attention
tspec task tag add prepare-gpu gpu --change audio-attention
```

若最后一步使已经开工的训练新增未满足的前置，修改会被拒绝。核对受影响任务；若决定承担后果，可显式提交：

```sh
tspec task tag add prepare-gpu gpu --change audio-attention --force
tspec task dependency list prepare-gpu --reverse --change audio-attention
```

系统保留运行与历史。根据实际影响自行安排后续工作，不能用强制参数绕过权限或依赖环检查。
