---
description: Example of declaring one blocking dependency.
---
** WHEN ** the evaluator must not start before training completes
** THEN ** declare a dependency from `evaluator` to `training` before starting either task.
