# CLI settings (config.json)

> Every field of config.json: how the tspec CLI behaves on your machine.

## Location

The CLI keeps its machine-level settings at `~/.config/tspec/config.json` on macOS and Linux, and `%APPDATA%\tspec\config.json` on Windows. `$XDG_CONFIG_HOME` wins on every platform when set. The `tspec config` command reads and edits it.

## Fields

| Key | Type | Required | Effect |
| --- | --- | --- | --- |
| `profile` | string: `core` or `custom` | No | Picks the workflow set `tspec init` installs |
| `workflows` | list of strings | No | The workflow list a `custom` profile installs |
| `defaultStore` | string | No | Machine-level fallback store for root resolution |
| `skillsScope` | string: `global` or `project` | No | Where `tspec init` puts skills in a project that has none |
| `telemetry` | map | No | Telemetry opt-out, anonymous id, and notice-seen state |

### profile

Which workflow set `tspec init` installs. Defaults to `core`: propose, explore, apply, update, sync, and archive. Setting `custom` installs exactly the `workflows` list instead.

### workflows

The workflows a `custom` profile installs; ignored when the profile is `core`. Valid ids: `propose`, `explore`, `new`, `continue`, `apply`, `update`, `ff`, `sync`, `archive`, `bulk-archive`, `verify`, `onboard`.

### defaultStore

The machine-level fallback store id for root resolution, consulted only when no `--store` flag, local `tspec/`, or project `store:` pointer resolves. The full ladder is [Root resolution](../../multi-repo/stores.md#where-artifacts-get-created-when-using-stores).

### skillsScope

Set `tspec config set skillsScope project` to keep skills in new repos on this machine. The default is `global`. A project that already has skills keeps them. See [setup](../../start/setup.md#install-the-skills-once-for-every-project) to switch a repo.

### telemetry

The CLI stores your anonymous id and whether the first-run notice was shown. Set `telemetry.enabled` to `false` to disable telemetry. You can also opt out with `TSPEC_TELEMETRY=0` or `DO_NOT_TRACK=1` in your environment.

## Example

A filled-in config.json:

```json
{
  "profile": "core",
  "telemetry": {
    "anonymousId": "5f8a2c1e-4b6d-4f9a-9c3d-7e1b2a8d4c6f",
    "noticeSeen": true
  }
}
```
