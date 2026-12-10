function routerLinksErrorText(error) {
    if (error === null || error === undefined) return "Packet Tracer returned no error details";
    return String(error.message || error);
}

function runRouterLinks(ipcApi, options) {
    "use strict";

    var lines = [options.apply ? "APPLY" : "PREVIEW"];
    var ROUTER = 0;
    var ETHERNET_CROSS = 8101;
    var MASK_30 = 4294967292;
    var IPV4_SPACE = 4294967296;

    function ipv4(value) {
        var str = String(value).trim();
        if (!/^[0-9]{1,3}([.][0-9]{1,3}){3}$/.test(str)) return null;
        var parts = str.split(".");
        var number = 0;
        for (var i = 0; i < parts.length; i++) {
            if (Number(parts[i]) > 255) return null;
            number = number * 256 + Number(parts[i]);
        }
        return number;
    }

    function dotted(number) {
        return [number >>> 24, (number >>> 16) & 255, (number >>> 8) & 255, number & 255].join(".");
    }

    function subnet(ip, mask) {
        if (mask === null) return null;
        var size = IPV4_SPACE - mask;
        if ((size & (size - 1)) !== 0) return null;
        var start = ip - ip % size;
        return { first: start, last: start + size - 1, size: size };
    }

    function readPool(value) {
        var parts = String(value).split("/");
        var ip = ipv4(parts[0]);
        var prefix = Number(parts[1]);
        var size = Math.pow(2, 32 - prefix);
        if (parts.length !== 2 || !/^\d{1,2}$/.test(parts[1]) || ip === null ||
            prefix < 8 || prefix > 30 || ip % size !== 0) {
            throw new Error("pool requires an aligned IPv4 network with a prefix from /8 to /30");
        }
        return { next: ip, last: ip + size - 1 };
    }

    function cableId(port) {
        var cable = port.getLink();
        if (!cable) return null;
        var id = String(cable.getObjectUuid());
        if (!id || id === "null" || id === "undefined" || id === "[object Object]") {
            throw new Error("Cannot identify cable on " + port.getName());
        }
        return id;
    }

    function pairKey(a, b) {
        return JSON.stringify([a, b].sort());
    }

    function endpointLabel(end) {
        return end.router.name + " " + end.name;
    }

    function linkLabel(link) {
        return endpointLabel(link.a) + " <-> " + endpointLabel(link.b);
    }

    function copper(port) {
        var type = Number(port.getType());
        return type >= 2 && type <= 4;
    }

    function scan(network) {
        var routers = Object.create(null);
        var counts = Object.create(null);
        var cables = Object.create(null);
        var reserved = [];
        for (var i = 0; i < network.getDeviceCount(); i++) {
            var device = network.getDeviceAt(i);
            var name = String(device.getName());
            counts[name] = (counts[name] || 0) + 1;
            var router = Number(device.getType()) === ROUTER ? { name: name, free: [] } : null;
            if (router) routers[name] = router;
            for (var j = 0; j < device.getPortCount(); j++) {
                var port = device.getPortAt(j);
                var end = { router: router, name: String(port.getName()), port: port };
                if (typeof port.getIpAddress === "function") {
                    var ip = ipv4(port.getIpAddress());
                    if (ip) {
                        var block = subnet(ip, ipv4(port.getSubnetMask()));
                        reserved.push({ end: end, block: block });
                    }
                }
                if (!router) continue;
                var id = cableId(port);
                if (id) {
                    if (!cables[id]) cables[id] = [];
                    cables[id].push(end);
                } else if (copper(port)) {
                    router.free.push(end);
                }
            }
        }
        var links = [];
        var neighbors = Object.create(null);
        Object.keys(cables).forEach(function (id) {
            var ends = cables[id];
            if (ends.length !== 2 || ends[0].router === ends[1].router) return;
            links.push({ a: ends[0], b: ends[1], id: id });
            neighbors[pairKey(ends[0].router.name, ends[1].router.name)] = true;
        });
        return { routers: routers, counts: counts, links: links, neighbors: neighbors, reserved: reserved };
    }

    function selectTopology(state) {
        var names = options.routers.length ? options.routers : Object.keys(state.routers);
        var selected = Object.create(null);
        names.slice().sort().forEach(function (name) {
            if (!state.routers[name]) throw new Error("Unknown router: " + name);
            if (state.counts[name] !== 1) throw new Error("Duplicate device label: " + name);
            selected[name] = true;
        });
        names = Object.keys(selected);
        var pairs = [];
        if (options.topology === "mesh") {
            for (var i = 0; i < names.length; i++) {
                for (var j = i + 1; j < names.length; j++) pairs.push([names[i], names[j]]);
            }
        } else if (options.topology === "pairs") {
            if (!options.pairs.length) throw new Error("Set at least one pair in pairs mode");
            pairs = options.pairs;
        } else if (options.topology !== "existing") {
            throw new Error("topology must be existing, mesh or pairs");
        }
        var wanted = Object.create(null);
        var missing = [];
        pairs.forEach(function (pair) {
            if (!Array.isArray(pair) || pair.length !== 2 || pair[0] === pair[1] ||
                !selected[pair[0]] || !selected[pair[1]]) {
                throw new Error("Invalid router pair: " + JSON.stringify(pair));
            }
            var key = pairKey(pair[0], pair[1]);
            if (wanted[key]) return;
            wanted[key] = true;
            if (!state.neighbors[key]) missing.push(pair);
        });
        var links = state.links.filter(function (link) {
            var a = link.a.router.name;
            var b = link.b.router.name;
            return options.topology === "pairs" ? wanted[pairKey(a, b)] : selected[a] && selected[b];
        });
        return { links: links, missing: missing };
    }

    function prepareCable(pair, state, getWorkspace) {
        var a = state.routers[pair[0]].free.shift();
        var b = state.routers[pair[1]].free.shift();
        if (!a || !b) {
            if (a) a.router.free.unshift(a);
            if (b) b.router.free.unshift(b);
            lines.push("SKIP CABLE " + pair.join(" <-> ") + " | no free copper port");
            return null;
        }
        var link = { a: a, b: b, id: null };
        var label = linkLabel(link);
        if (!options.apply) {
            lines.push("PLAN CABLE " + label);
            return link;
        }
        try {
            if (cableId(a.port) || cableId(b.port)) throw new Error("a port is already in use");
            var accepted = getWorkspace().createLink(a.router.name, a.name, b.router.name, b.name, ETHERNET_CROSS);
            link.id = cableId(a.port);
            if (!link.id || link.id !== cableId(b.port)) {
                throw new Error(accepted === false ? "Packet Tracer rejected createLink" : "cable readback failed");
            }
            lines.push("ADDED CABLE " + label);
            return link;
        } catch (error) {
            lines.push("FAILED CABLE " + label + " | " + routerLinksErrorText(error));
            return null;
        }
    }

    function readEnd(end) {
        var port = end.port;
        var state = (port.isPortUp() ? "up" : "down") + "/" +
            (port.isProtocolUp() ? "up" : "down");
        var ip = typeof port.getIpAddress === "function" ? ipv4(port.getIpAddress()) : null;
        var mask = ip ? ipv4(port.getSubnetMask()) : null;
        var dhcp = typeof port.isDhcpClientOn === "function" && port.isDhcpClientOn();
        return { ip: ip, mask: mask, state: state, power: port.getPower(), dhcp: dhcp };
    }

    function isHost(ip, block) {
        return block.size === 2 || (ip > block.first && ip < block.last);
    }

    function overlapping(block, reserved, link) {
        return reserved.filter(function (entry) {
            return entry.end !== link.a && entry.end !== link.b && entry.block &&
                entry.block.first <= block.last && block.first <= entry.block.last;
        });
    }

    function checkAddress(a, b, reserved, link) {
        if (a.ip === null || b.ip === null) return "IPv4 unavailable";
        if (!a.ip || !b.ip) return "IPv4 missing";
        if (a.ip === b.ip) return "duplicate IPv4";
        if (a.mask !== b.mask) return "different masks";
        var block = subnet(a.ip, a.mask);
        if (!block) return "invalid mask";
        if (b.ip < block.first || b.ip > block.last) return "different subnets";
        if (!isHost(a.ip, block) || !isHost(b.ip, block)) return "network, broadcast or /32 address";
        if (overlapping(block, reserved, link).length) return "subnet overlaps another interface";
        return "IPv4 OK";
    }

    function configPlan(a, b, link, check, reserved, pool) {
        if (a.ip === null || b.ip === null) throw new Error("IPv4 unavailable");
        if (a.ip && b.ip) {
            if (check !== "IPv4 OK") throw new Error(check);
            return [a.ip, b.ip, a.mask, null];
        }
        if (a.dhcp || b.dhcp) throw new Error("DHCP is enabled on a link endpoint");
        if (reserved.some(function (entry) { return !entry.block; })) {
            throw new Error("an existing IPv4 interface has an unreadable mask");
        }
        if (a.ip || b.ip) {
            var known = a.ip ? a : b;
            var block = subnet(known.ip, known.mask);
            if (!block || (block.size !== 2 && block.size !== 4)) {
                throw new Error("a single configured endpoint requires /30 or /31");
            }
            if (!isHost(known.ip, block)) throw new Error("existing IPv4 is a network or broadcast address");
            if (overlapping(block, reserved, link).length) throw new Error("subnet overlaps another interface");
            var peer = block.first + block.last - known.ip;
            return [a.ip || peer, b.ip || peer, known.mask, block];
        }
        var candidate;
        while (pool.next <= pool.last) {
            candidate = subnet(pool.next, MASK_30);
            var hits = overlapping(candidate, reserved, link);
            if (!hits.length) return [pool.next + 1, pool.next + 2, MASK_30, candidate];
            pool.next = hits.reduce(function (next, entry) {
                return Math.max(next, Math.ceil((entry.block.last + 1) / 4) * 4);
            }, pool.next + 4);
        }
        throw new Error("no free /30 in the pool");
    }

    function describe(end, snapshot) {
        var address = snapshot.ip === null ? "-" : dotted(snapshot.ip);
        if (snapshot.mask !== null) address += " " + dotted(snapshot.mask);
        return endpointLabel(end) + " [" + snapshot.state + " " +
            address + "]";
    }

    function configure(link, a, b, plan, reserved) {
        var ends = [link.a, link.b];
        var old = [a, b];
        var changes = ends.filter(function (end, index) {
            if (old[index].ip && old[index].power) return false;
            if ((!old[index].ip && typeof end.port.setIpSubnetMask !== "function") ||
                (!old[index].power && typeof end.port.setPower !== "function")) {
                throw new Error("unsupported port: " + endpointLabel(end));
            }
            return true;
        });
        if (plan[3]) reserved.push({ end: null, block: plan[3] });
        changes.forEach(function (end) {
            var index = end === link.a ? 0 : 1;
            var ip = plan[index];
            var mask = plan[2];
            var title = endpointLabel(end);
            var description = (old[index].ip ? "" : "IPv4 " + dotted(ip) + " " + dotted(mask) + " ") +
                (old[index].power ? "" : "no shutdown");
            lines.push((options.apply ? "TRY " : "PLAN ") + title + " | " + description.trim());
            if (!options.apply) return;
            try {
                var current = readEnd(end);
                if (cableId(end.port) !== link.id || current.ip !== old[index].ip ||
                    current.mask !== old[index].mask || current.dhcp !== old[index].dhcp) {
                    throw new Error("interface changed since planning");
                }
                if (!current.ip) {
                    end.port.setIpSubnetMask(dotted(ip), dotted(mask));
                    var assigned = readEnd(end);
                    if (assigned.ip !== ip || assigned.mask !== mask) throw new Error("IPv4 readback failed");
                }
                if (!current.power) end.port.setPower(true);
                var after = readEnd(end);
                if (!after.power || after.ip !== ip || after.mask !== mask) throw new Error("configuration readback failed");
                lines.push("VERIFIED " + title);
            } catch (error) {
                lines.push("FAILED " + title + " | " + routerLinksErrorText(error));
            }
        });
    }

    try {
        var app = ipcApi.appWindow();
        var state = scan(ipcApi.network());
        var topology = selectTopology(state);
        var pool = options.configureIPv4 ? readPool(options.pool) : null;
        var workspace;
        var workspaceError;
        var getWorkspace = function () {
            if (workspace) return workspace;
            if (workspaceError) throw workspaceError;
            try {
                var active = app.getActiveWorkspace();
                if (!active) throw new Error("No active topology");
                workspace = active.getLogicalWorkspace();
                if (!workspace) throw new Error("No logical workspace returned");
                return workspace;
            } catch (error) {
                workspaceError = new Error("Cannot access the logical workspace: " + routerLinksErrorText(error));
                throw workspaceError;
            }
        };
        var links = topology.links.slice();
        topology.missing.forEach(function (pair) {
            var link = prepareCable(pair, state, getWorkspace);
            if (link) links.push(link);
        });
        var ready = 0;
        lines.push("AUDIT | existing links: " + topology.links.length + " | missing pairs: " + topology.missing.length);
        links.forEach(function (link) {
            try {
                var a = readEnd(link.a);
                var b = readEnd(link.b);
                var check = checkAddress(a, b, state.reserved, link);
                var ok = !!link.id && a.state === "up/up" && b.state === "up/up" && check === "IPv4 OK";
                if (ok) ready++;
                lines.push((ok ? "OK " : "CHECK ") + describe(link.a, a) + " <-> " +
                    describe(link.b, b) + " | " + check);
                if (pool) configure(link, a, b, configPlan(a, b, link, check, state.reserved, pool), state.reserved);
            } catch (error) {
                lines.push("MANUAL " + linkLabel(link) + " | " + routerLinksErrorText(error));
            }
        });
        lines.push("Both ends up/up with valid IPv4 before fixes: " + ready + "/" + links.length);
    } catch (error) {
        lines.push("ERROR " + routerLinksErrorText(error));
    }
    var report = lines.join("\n");
    if (options.copyReport !== false) ipcApi.appWindow().setClipboardText(report);
    return report;
}

var routerLinksMenu;
var routerLinksMenuItem;
var routerLinksWindowId;
var routerLinksPreview;

function main() {
    var menu = ipc.appWindow().getMenuBar().getExtensionsPopupMenu();
    routerLinksMenu = menu;
    routerLinksMenuItem = menu.insertItem("", "Router Links");
    menu.getMenuItemByUuid(routerLinksMenuItem).registerEvent("onClicked", null, routerLinksOpen);
}

function routerLinksOpen() {
    var window = routerLinksWindowId ? webViewManager.getWebView(routerLinksWindowId) : null;
    if (!window) {
        routerLinksPreview = null;
        window = webViewManager.createWebView("Router Links", "this-sm:router-links.html", 780, 710);
        routerLinksWindowId = window.getWebViewId();
        window.registerEvent("closed", null, routerLinksClosed);
    }
    window.show();
}

function routerLinksClosed() {
    routerLinksWindowId = null;
    routerLinksPreview = null;
}

function cleanUp() {
    if (routerLinksWindowId) webViewManager.closeWebView(routerLinksWindowId);
    routerLinksClosed();
    if (routerLinksMenuItem) {
        var item = routerLinksMenu.getMenuItemByUuid(routerLinksMenuItem);
        if (item) item.unregisterEvent("onClicked", null, routerLinksOpen);
        routerLinksMenu.removeItemUuid(routerLinksMenuItem);
        routerLinksMenuItem = null;
    }
}

function routerLinksReply(request, data) {
    if (!routerLinksWindowId) return;
    var window = webViewManager.getWebView(routerLinksWindowId);
    if (!window) return;
    var payload = JSON.stringify([request, data]).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
    window.evaluateJavaScriptAsync("window.routerLinksReceive.apply(null, " + payload + ")");
}

function routerLinksDevices(request) {
    try {
        routerLinksPreview = null;
        var network = ipc.network();
        var names = [];
        for (var i = 0; i < network.getDeviceCount(); i++) {
            var device = network.getDeviceAt(i);
            if (Number(device.getType()) === 0) names.push(String(device.getName()));
        }
        routerLinksReply(request, { names: names.sort() });
    } catch (error) {
        routerLinksReply(request, { error: routerLinksErrorText(error) });
    }
}

function routerLinksRun(request, action, settings) {
    try {
        var options = JSON.parse(settings);
        options.copyReport = false;
        options.apply = false;
        var app = ipc.appWindow();
        var workspace = app.getActiveWorkspace();
        var workspaceId = workspace && typeof workspace.getObjectUuid === "function" ?
            String(workspace.getObjectUuid()) : "";
        var report = runRouterLinks(ipc, options);
        var valid = !/^ERROR /m.test(report);
        var hasChanges = /^PLAN /m.test(report);
        var previous = routerLinksPreview;
        routerLinksPreview = null;
        if (action === "apply") {
            if (!valid || !hasChanges || !previous || previous.workspaceId !== workspaceId ||
                previous.settings !== settings || previous.report !== report) {
                routerLinksReply(request, { report: report, error: "The plan changed. Generate a new preview." });
                return;
            }
            options.apply = true;
            routerLinksReply(request, { report: runRouterLinks(ipc, options) });
            return;
        }
        if (valid && hasChanges) routerLinksPreview = { workspaceId: workspaceId, settings: settings, report: report };
        routerLinksReply(request, { report: report, canApply: valid && hasChanges, valid: valid });
    } catch (error) {
        routerLinksPreview = null;
        routerLinksReply(request, { error: routerLinksErrorText(error) });
    }
}

if (typeof module !== "undefined" && module.exports) module.exports = runRouterLinks;
