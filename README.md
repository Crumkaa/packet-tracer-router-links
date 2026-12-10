# Packet Tracer Router Links

Open-source Cisco Packet Tracer extension for auditing, wiring, and configuring router-to-router links from an English GUI.

![Router Links window in Packet Tracer with an IPv4 audit preview for 10 routers](docs/router-links-screenshot.png)

## What it does

- Audits direct links and reports interface status and IPv4 configuration.
- Plans a full mesh or a list of selected pairs using available copper Ethernet ports.
- Creates crossover cables, assigns free `/30` subnets, and optionally enables the interfaces.
- Preserves configured IPv4 addresses and reports conflicts, exhausted address pools, and unavailable ports.
- Shows a read-only preview and rechecks the plan before applying changes.

## Installation

1. Download [router-links.pts](./router-links.pts) using **Download raw file** on GitHub.
2. In Packet Tracer, open **Extensions → Scripting → Configure PT Script Modules → Add…** and select the file. If an earlier Router Links module is installed, stop it and remove its entry first.
3. If the module is stopped, select **Router Links** and click **Start**.
4. Open your topology and select **Extensions → Router Links**.

Router Links uses Packet Tracer's built-in Script Engine. PTBuilder, Node.js, and a separate service are unnecessary to run the installed module.

## Usage

| Mode | What it checks or plans |
|---|---|
| Existing links | Audits existing direct connections between the selected routers. |
| Full mesh | Plans every unordered pair in the selection and skips pairs that run out of free ports. |
| Selected pairs | Limits the audit and plan to the pairs added in the window. |

Select **Preview** to check the plan, then **Apply plan** to make changes. The default pool is `10.0.0.0/24`. Clear **Configure IPv4 and enable ports** to limit changes to cabling. Run another preview after ports have had time to come up.

## Development

- [router-links.js](./router-links.js) contains the Script Engine code and planner.
- [router-links.html](./router-links.html) contains the settings window.
- [labs.test.js](./labs.test.js) covers cabling, port limits, address-pool exhaustion, and repeated application using a simulated IPC API.

```sh
node --test labs.test.js
node tools/build-router-pts.js
```

The build embeds the JavaScript and HTML sources in `router-links.pts` and verifies that the generated package decodes to the original payload. The packer uses the CAST-256 substitution tables published in [RFC 2612](https://www.rfc-editor.org/rfc/rfc2612).

## License

[MIT License](./LICENSE)
