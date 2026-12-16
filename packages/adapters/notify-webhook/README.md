# @qajitsu/adapter-notify-webhook

QAJitsu notifier: core-written messages to Slack, Microsoft Teams or a webhook (REQ-PUB-12).

A [QAJitsu](https://github.com/BogiLoco/qajitsu) plugin (REQ-GEN-11).

## Install

Install it into a QAJitsu installation with `qj plugin add notify-webhook`; `qj doctor` names it when a project has
`notifications.channels`.

## What it may do

The guard holds the plugin to this manifest at install and before every load (ADR-0015).

- Types: notifier
- Permissions: network
- Hosts: config (the channel's URL)
- Secrets: webhook URL

## Licence

Apache-2.0
