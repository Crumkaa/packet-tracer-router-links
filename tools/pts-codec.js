const fs = require("node:fs");
const zlib = require("node:zlib");
const assert = require("node:assert/strict");
const boxes = fs.readFileSync(__dirname + "/cast-boxes.txt", "utf8").trim()
    .split(/\s+/).map(value => parseInt(value, 16));
const words = bytes => Array.from({ length: bytes.length / 4 }, (_, i) => bytes.readUInt32BE(i * 4));
const bytes = values => {
    const output = Buffer.alloc(values.length * 4);
    values.forEach((value, i) => output.writeUInt32BE(value >>> 0, i * 4));
    return output;
};

function f(type, data, rotation, mask) {
    const value = type === 0 ? mask + data : type === 1 ? mask ^ data : mask - data;
    const rotated = (value << rotation) | (value >>> ((32 - rotation) & 31));
    const a = boxes[rotated >>> 24];
    const b = boxes[256 + ((rotated >>> 16) & 255)];
    const c = boxes[512 + ((rotated >>> 8) & 255)];
    const d = boxes[768 + (rotated & 255)];
    if (type === 0) return ((a ^ b) - c + d) | 0;
    if (type === 1) return ((a - b + c) ^ d) | 0;
    return (((a + b) ^ c) - d) | 0;
}

function cast(key) {
    const state = words(Buffer.concat([key, Buffer.alloc(32 - key.length)]));
    const keyOrder = [6, 5, 4, 3, 2, 1, 0, 7];
    const dataOrder = [2, 1, 0, 3];
    const subkeys = [];
    let mask = 0x5a827999;
    let rotation = 19;
    for (let i = 0; i < 12; i++) {
        for (let j = 0; j < 16; j++) {
            const step = j % 8;
            const index = keyOrder[step];
            state[index] ^= f(step % 3, state[(index + 1) % 8], rotation, mask);
            rotation = (rotation + 17) & 31;
            mask = (mask + 0x6ed9eba1) >>> 0;
        }
        subkeys.push({
            rotation: [state[0], state[2], state[4], state[6]].map(n => n & 31),
            mask: [state[7], state[5], state[3], state[1]]
        });
    }
    return input => {
        const block = words(input);
        subkeys.forEach((key, round) => {
            for (let i = 0; i < 4; i++) {
                const step = round < 6 ? i : 3 - i;
                const index = dataOrder[step];
                block[index] ^= f(step % 3, block[(index + 1) % 4], key.rotation[step], key.mask[step]);
            }
        });
        return bytes(block);
    };
}

assert.equal(cast(Buffer.from("2342bb9efa38542c0af75647f29f615d", "hex"))(Buffer.alloc(16))
    .toString("hex"), "c842a08972b43d20836c91d1b7530f6b");

const encryptBlock = cast(Buffer.alloc(16, 0x12));
const xor = (a, b) => a.map((n, i) => n ^ b[i]);
function double(a) {
    const result = a.map((n, i) => (n << 1) | ((a[i + 1] || 0) >>> 7));
    if (a[0] & 128) result[15] ^= 0x87;
    return result;
}

function mac(domain, input) {
    const prefix = Buffer.alloc(16);
    prefix[15] = domain;
    const data = Buffer.concat([prefix, input]);
    let state = Buffer.alloc(16);
    let offset = 0;
    while (offset + 16 < data.length) {
        state = encryptBlock(xor(state, data.subarray(offset, offset + 16)));
        offset += 16;
    }
    const tail = data.subarray(offset);
    let pad = Buffer.alloc(16);
    tail.copy(pad);
    let tweak = double(encryptBlock(Buffer.alloc(16)));
    if (tail.length < 16) {
        pad[tail.length] = 128;
        tweak = double(tweak);
    }
    return encryptBlock(xor(state, xor(pad, tweak)));
}

const initialCounter = mac(0, Buffer.alloc(16, 0xfe));
const header = mac(1, Buffer.alloc(0));
function ctr(data) {
    const counter = Buffer.from(initialCounter);
    const output = Buffer.alloc(data.length);
    for (let i = 0; i < data.length; i += 16) {
        const next = data.subarray(i, i + 16);
        xor(next, encryptBlock(counter)).copy(output, i);
        for (let j = 15; j >= 0; j--) {
            counter[j]++;
            if (counter[j] !== 0) break;
        }
    }
    return output;
}

function tag(data) {
    return xor(xor(initialCounter, header), mac(2, data));
}

function outerTransform(data) {
    return data.map((n, i) => n ^ ((data.length - i * data.length) & 255)).reverse();
}

function undoOuter(data) {
    return Buffer.from(data).reverse().map((n, i) => n ^ ((data.length - i * data.length) & 255));
}

function probe(original) {
    for (const [name, data] of Object.entries({
        raw: original, undoOuter: undoOuter(original), outerTransform: outerTransform(original),
        reversed: Buffer.from(original).reverse()
    })) {
        for (const start of [0, 4, 8, 12, 16, 20]) {
            for (const first of [false, true]) {
                const payload = data.subarray(start);
                const ciphertext = first ? payload.subarray(16) : payload.subarray(0, -16);
                const expected = first ? payload.subarray(0, 16) : payload.subarray(-16);
                if (expected.equals(tag(ciphertext))) {
                    console.log({ name, start, first });
                    return ctr(ciphertext);
                }
            }
        }
    }
    throw new Error("No matching CAST-256-EAX layout");
}

function decompress(input) {
    let data = input;
    for (let depth = 0; depth < 3; depth++) {
        if (data.toString("utf8", 0, 30).trimStart().startsWith("<")) return data;
        let next;
        for (const [name, candidate] of Object.entries({
            raw: data, xorSize: data.map((n, i) => n ^ ((data.length - i) & 255)),
            alternating: data.map((n, i) => n ^ ((data.length + (i % 2 ? i : -i)) & 255))
        })) {
            for (const offset of [0, 4, 8, 12]) {
                try {
                    next = zlib.inflateSync(candidate.subarray(offset));
                    console.log({ depth, name, offset, length: next.length });
                    break;
                } catch {}
            }
            if (next) break;
        }
        if (!next) throw new Error("No zlib layer at " + data.subarray(0, 40).toString("hex"));
        data = next;
    }
    return data;
}

if (require.main === module) {
    const source = fs.readFileSync(process.argv[2]);
    const xml = decompress(probe(source));
    fs.writeFileSync(process.argv[3], xml);
}
module.exports = { probe, decompress, ctr, tag, outerTransform };
