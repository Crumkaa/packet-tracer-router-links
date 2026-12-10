function makeLab(id, title, size, mode, pool, mixed, reserve) {
    const devices = [];
    const cables = [];
    const pairs = [];
    const routerNames = [];

    function device(name, model, ports, x, y) {
        const entry = { name, model, ports: ports.map(name => ({ name })), x, y };
        devices.push(entry);
        return entry;
    }

    function cable(a, ap, b, bp, type = "eStraightThrough") {
        cables.push({ a: a.name, ap, b: b.name, bp, type });
    }

    for (let i = 0; i < size; i++) {
        const site = String(i + 1).padStart(2, "0");
        const x = 170 + (i % 5) * 295;
        const y = 95 + Math.floor(i / 5) * 290;
        const is1841 = mixed && i % 3 === 0;
        const uplink = is1841 ? "FastEthernet0/0" : "GigabitEthernet0/0";
        const routerPorts = is1841 ? [uplink, "FastEthernet0/1"] :
            [uplink, "GigabitEthernet0/1", "GigabitEthernet0/2"];
        const router = device("R-" + site, is1841 ? "1841" : "2911", routerPorts, x, y);
        routerNames.push(router.name);
        const lan = device("SW-" + site, "2950-24", ["FastEthernet0/1", "FastEthernet0/2", "FastEthernet0/3"], x, y + 55);
        const access = device("ACC-" + site, "2950-24", ["FastEthernet0/1", "FastEthernet0/2", "FastEthernet0/3"], x - 70, y + 116);
        const pc = device("PC-" + site, "PC-PT", ["FastEthernet0"], x - 70, y + 181);
        const server = device("SRV-" + site, "Server-PT", ["FastEthernet0"], x + 70, y + 181);
        const small = reserve && i === 0;
        const lanBase = small ? "10.0.0." : "172.20." + (i + 1) + ".";
        const mask = small ? "255.255.255.252" : "255.255.255.0";
        Object.assign(router.ports[0], { ip: lanBase + "1", mask, power: true });
        Object.assign(pc.ports[0], { ip: lanBase + "2", mask, gateway: lanBase + "1", power: true });
        if (!small) Object.assign(server.ports[0], { ip: lanBase + "3", mask, gateway: lanBase + "1", power: true });
        cable(router, uplink, lan, "FastEthernet0/1");
        cable(lan, "FastEthernet0/2", access, "FastEthernet0/1", "eCrossOver");
        cable(access, "FastEthernet0/2", pc, "FastEthernet0");
        if (reserve) {
            const standby = device("RED-" + site, "2950-24", ["FastEthernet0/1", "FastEthernet0/2", "FastEthernet0/3"], x + 70, y + 116);
            cable(lan, "FastEthernet0/3", standby, "FastEthernet0/1", "eCrossOver");
            cable(access, "FastEthernet0/3", standby, "FastEthernet0/2", "eCrossOver");
            cable(standby, "FastEthernet0/3", server, "FastEthernet0");
        } else if (mixed) {
            cable(lan, "FastEthernet0/3", server, "FastEthernet0");
        } else {
            cable(access, "FastEthernet0/3", server, "FastEthernet0");
        }
    }

    if (mode === "pairs") {
        routerNames.forEach((name, i) => pairs.push([name, routerNames[(i + 1) % size]]));
    }
    return { id, title, options: { topology: mode, routers: [], pairs, configureIPv4: true, pool }, devices, cables };
}

const labs = [
    makeLab("campus-ring", "Campus ring", 12, "pairs", "10.0.0.0/24", false, false),
    makeLab("regional-mesh", "Regional mesh with limited ports", 18, "mesh", "10.0.0.0/24", true, false),
    makeLab("datacenter-pool-pressure", "Data center with a nearly full pool", 10, "pairs", "10.0.0.0/28", false, true)
];

module.exports = labs;
if (require.main === module) process.stdout.write(JSON.stringify(labs, null, 2));
