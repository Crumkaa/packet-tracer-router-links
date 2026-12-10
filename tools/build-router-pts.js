const fs = require("node:fs");
const zlib = require("node:zlib");
const assert = require("node:assert/strict");
const path = require("node:path");
const { probe, decompress, ctr, tag, outerTransform } = require("./pts-codec");

function layer(data) {
    const header = Buffer.alloc(4);
    header.writeUInt32BE(data.length);
    const packed = Buffer.concat([header, zlib.deflateSync(data)]);
    return packed.map((byte, i) => byte ^ ((packed.length + (i % 2 ? i : -i)) & 255));
}

function encode(xml) {
    return encryptContainer(layer(layer(xml)));
}

function encryptContainer(payload) {
    const encrypted = ctr(payload);
    return outerTransform(Buffer.concat([encrypted, tag(encrypted)]));
}

const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "router-links.js"));
const gui = fs.readFileSync(path.join(root, "router-links.html"));
const standalone = Buffer.from(`<PACKET_TRACER_SCRIPT_MODULE>
 <SCRIPT_MODULE>
  <PT_APP_META>
   <PT_VERSION>8.2.1.0118</PT_VERSION>
   <IPC_VERSION/>
   <NAME>Router Links</NAME>
   <VERSION>1.3</VERSION>
   <ID>local.routerlinks</ID>
   <DESCRIPTION>Preview and apply inter-router cable and IPv4 plans in the active topology.</DESCRIPTION>
   <AUTHOR>Router Links contributors</AUTHOR>
   <CONTACT/>
   <EXECUTABLE_PATH/>
   <DETACHED>false</DETACHED>
   <KEY/>
   <SECURITY_SETTINGS>
    <PRIVILEGE>GET_NETWORK_INFO</PRIVILEGE>
    <PRIVILEGE>CHANGE_NETWORK_INFO</PRIVILEGE>
    <PRIVILEGE>CHANGE_GUI</PRIVILEGE>
    <PRIVILEGE>MISC_GUI</PRIVILEGE>
    <PRIVILEGE>APPLICATION</PRIVILEGE>
   </SECURITY_SETTINGS>
   <LOADING>ON_STARTUP</LOADING>
   <SAVING>NEVER</SAVING>
   <INSTANCES>1</INSTANCES>
   <MANDATORY>false</MANDATORY>
   <ASYNC_PROMPTED>true</ASYNC_PROMPTED>
   <CERTIFICATE/>
   <SIGNATURE/>
  </PT_APP_META>
  <PASSWORD/>
  <OPEN_IF_DENIED/>
  <SCRIPTS>
   <SCRIPT>
    <ID>Main.js</ID>
    <CONTENT><![CDATA[${source.toString("base64")}]]></CONTENT>
   </SCRIPT>
   <SCRIPT_DATA_STORES/>
  </SCRIPTS>
  <INTERFACES>
   <INTERFACE>
    <ID>router-links.html</ID>
    <CONTENT><![CDATA[${gui.toString("base64")}]]></CONTENT>
   </INTERFACE>
  </INTERFACES>
  <NEW_DEVICE_CUSTOM_INTERFACES/>
 </SCRIPT_MODULE>
</PACKET_TRACER_SCRIPT_MODULE>
`);

const result = encode(standalone);
assert.deepEqual(decompress(probe(result)), standalone);
fs.writeFileSync(path.join(root, "router-links.pts"), result);
