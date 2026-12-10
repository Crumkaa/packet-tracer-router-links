const assert = require("node:assert/strict");
const { test } = require("node:test");
const run = require("./router-links");
const labs = require("./labs");

function model(lab) {
    let serial = 0;
    let writes = 0;
    const devices = lab.devices.map(entry => {
        const type = /^R-/.test(entry.name) ? 0 : entry.model === "2950-24" ? 1 : 8;
        const ports = entry.ports.map(spec => ({
            ip: spec.ip || "0.0.0.0", mask: spec.mask || "0.0.0.0", power: Boolean(spec.power || type !== 0),
            getName: () => spec.name,
            getType: () => spec.name.startsWith("Gigabit") ? 4 : 3,
            getLink() { return this.link; },
            getIpAddress() { return this.ip; },
            getSubnetMask() { return this.mask; },
            isDhcpClientOn() { return false; },
            getPower() { return this.power; },
            isPortUp() { return this.power && Boolean(this.peer?.power); },
            isProtocolUp() { return this.isPortUp(); },
            setPower(power) { this.power = power; writes++; },
            setIpSubnetMask(ip, mask) { this.ip = ip; this.mask = mask; writes++; }
        }));
        return { type, ports, getName: () => entry.name, getType: () => type,
            getPortCount: () => ports.length, getPortAt: i => ports[i] };
    });
    const index = new Map(devices.map(device => [device.getName(), device]));
    const portAt = (name, port) => index.get(name).ports.find(p => p.getName() === port);
    const direct = [];
    function connect(a, ap, b, bp) {
        const p = portAt(a, ap);
        const q = portAt(b, bp);
        assert.ok(p && q && !p.link && !q.link, "Every cable should use two available ports.");
        const id = String(++serial);
        p.link = q.link = { getObjectUuid: () => id };
        p.peer = q;
        q.peer = p;
        if (index.get(a).type === 0 && index.get(b).type === 0) direct.push([p, q]);
    }
    lab.cables.forEach(({ a, ap, b, bp }) => connect(a, ap, b, bp));
    const workspace = {
        createLink(a, ap, b, bp, type) {
            assert.equal(type, 8101);
            assert.equal(index.get(a).type, 0);
            assert.equal(index.get(b).type, 0);
            connect(a, ap, b, bp);
            writes++;
        }
    };
    const api = {
        network: () => ({ getDeviceCount: () => devices.length, getDeviceAt: i => devices[i] }),
        appWindow: () => ({ getActiveWorkspace: () => ({ getLogicalWorkspace: () => workspace }) })
    };
    const protectedPorts = devices.flatMap(device => device.ports).filter(port => port.link)
        .map(port => ({ port, link: port.link, ip: port.ip, mask: port.mask, power: port.power }));
    return {
        direct, writes: () => writes,
        run: (apply, options = {}) => run(api, { ...lab.options, ...options, apply, copyReport: false }),
        assertLanPreserved() {
            protectedPorts.forEach(({ port, link, ip, mask, power }) => {
                assert.equal(port.link, link);
                assert.equal(port.ip, ip);
                assert.equal(port.mask, mask);
                assert.equal(port.power, power);
            });
        }
    };
}

const count = (report, line) => report.split("\n").filter(value => value.startsWith(line)).length;
function verify(lab, expected) {
    const network = model(lab);
    assert.equal(network.direct.length, 0);
    assert.match(network.run(false, { topology: "existing" }), /existing links: 0/);
    const preview = network.run(false);
    assert.equal(network.writes(), 0);
    assert.equal(count(preview, "PLAN CABLE "), expected.added);
    assert.equal(count(preview, "SKIP CABLE "), expected.skipped);
    const applied = network.run(true);
    assert.equal(count(applied, "ADDED CABLE "), expected.added);
    assert.equal(network.direct.length, expected.added);
    assert.equal(count(applied, "VERIFIED "), expected.addressed * 2);
    assert.equal(count(applied, "MANUAL "), expected.added - expected.addressed);
    const addressed = network.direct.filter(pair => pair.every(port => port.ip !== "0.0.0.0"));
    const ips = addressed.flatMap(pair => pair.map(port => port.ip));
    assert.equal(new Set(ips).size, ips.length);
    if (lab.id === "datacenter-pool-pressure") {
        assert.ok(!ips.includes("10.0.0.1") && !ips.includes("10.0.0.2"));
        assert.match(applied, /no free \/30 in the pool/);
        assert.deepEqual(network.direct.filter(pair => pair[0].ip === "0.0.0.0").length, 7);
    }
    network.assertLanPreserved();
    const before = network.writes();
    const rerun = network.run(true);
    assert.equal(network.writes(), before);
    assert.match(rerun, new RegExp("valid IPv4 before fixes: " + expected.addressed + "/" + expected.added + "$"));
}

test("Campus ring connects twelve isolated router sites", () =>
    verify(labs[0], { added: 12, skipped: 0, addressed: 12 }));
test("Regional mesh respects port limits on mixed router models", () =>
    verify(labs[1], { added: 14, skipped: 139, addressed: 14 }));
test("Data center reserves the LAN subnet and reports exhausted IPv4 capacity", () =>
    verify(labs[2], { added: 10, skipped: 0, addressed: 3 }));
