// Run with node tests/sata-io.js. Extract the actual installer snippets.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {execFileSync} = require('node:child_process');
const script = fs.readFileSync(__dirname + '/../pve-manager-status.sh', 'utf8');
const widget = script.split("itemId: 'sata_status',")[1].split('\nEOF')[0];
const render = vm.runInNewContext('({' + widget.trimEnd().slice(0,-1) + ')', {
    gettext: String, Ext: {String: {htmlEncode: String}},
}).renderer;

const perl = script.match(/# Keep SATA[\s\S]*?encode_json\(.*sata_status\);/)[0]
    .replace(/my \$sata_read_json[\s\S]*?my \$scan = .*?;/, `
        my $sata_read_json = sub { return undef };
        my $scan = {devices => [
            {name => '/dev/sdaa', type => 'sat'},
            {name => '/dev/sdaa', type => 'megaraid,0'},
        ]};`)
    .replace("glob('/sys/block/sd*')", '()')
    .replace('"/sys/block/$1/stat"', '\\$fixture');
const [disk, raid] = JSON.parse(execFileSync('perl', ['-e', `
    use strict; use warnings; my $res = {};
    my $fixture = "1 0 4 2 3 0 8 9 0 0 0";
    ${perl}
    print $res->{sata_status};
`]));
assert.deepEqual(disk.io.counters, [1,4,2,3,8,9]);
assert.equal(raid.io, undefined);
const html = (...devices) => render(JSON.stringify(devices));
const show = (...devices) => html(...devices).replace(/<[^>]+>/g, ' ').replace(/ +/g, ' ');
disk.io.time = 100;
assert.match(show(disk, raid), /等待下次采样.*实时读写: 未报告/);
disk.io.time += 2;
disk.io.counters = [3,4100,7,4,8200,12];
assert.match(show(disk), /读取: 1.00 MiB\/s .*2.50 ms .*写入: 2.00 MiB\/s .*3.00 ms/);
disk.io.time++;
disk.io.counters.fill(0);
assert.match(show(disk), /等待下次采样/);
disk.io.time++;
assert.match(show(disk), /0.00 MiB\/s .*延迟: —/);
const ata = {logical_block_size: 4096, ata_device_statistics: {pages: [{number: 1, table: [
    {offset: 40, value: 1e9}, {offset: 24, value: 2e9, flags: {valid: false}},
]}]}, ata_smart_attributes: {table: [{name: 'Host_Writes_32MiB', raw: {value: 100}}]}};
assert.match(show(ata), /累计读取: 4.10 TB .*累计写入: 3.36 GB/);
assert.match(show({scsi_error_counter_log: {read: {gigabytes_processed: '42.123'}}}), /42.12 GB .*累计写入: 未报告/);
assert.match(show({logical_block_size: 512, ata_smart_attributes: {table: [
    {name: 'Total_LBAs_Written', raw: {value: 1e9}}, {id: 242, name: 'Unknown', raw: {value: 123}},
]}}), /累计读取: 未报告 .*累计写入: 未报告/);

const legacy = {logical_block_size: 512, ata_smart_attributes: {table: [
    {id: 242, name: 'Total_LBAs_Read', raw: {value: 100}}, {name: 'Host_Writes_32MiB', raw: {value: 100}},
]}};
assert.match(show(legacy), /累计读取: 未报告 .*累计写入: 3.36 GB/);
assert.match(show({...legacy, model_name: 'LITEON L8H-128V2G'}), /累计读取: 107.37 GB .*累计写入: 3.36 GB/);
legacy.ata_smart_attributes.table[0].name = 'LBAs_Read_1GiB';
assert.match(show(legacy), /累计读取: 107.37 GB/);

const liteon = {model_name: 'LITEON L8H-128V2G', firmware_version: 'F876201',
    logical_block_size: 512, ata_smart_attributes: {table: [
        {id: 241, name: 'Total_LBAs_Written', raw: {value: 23091}},
        {id: 242, name: 'Total_LBAs_Read', raw: {value: 23472}},
    ]}};
assert.match(show(liteon), /累计读取: 25\.20 TB .*累计写入: 24\.79 TB/);
assert.match(show({...liteon, model_name: 'Other SSD'}), /累计读取: 未报告 .*累计写入: 未报告/);

// Conflicting device statistics (~1.01 TiB written) must not mask model-specific counts.
const conflict = {...liteon, ata_device_statistics: {pages: [{number: 1, table: [
    {offset: 24, value: 2168958484}, {offset: 40, value: 0},
]}]}};
assert.match(show(conflict), /累计读取: 25\.20 TB .*累计写入: 24\.79 TB/);
assert.match(show({...conflict, model_name: 'Other SSD'}), /累计写入: 1\.11 TB/);
assert.doesNotMatch(show(liteon), /NAND|WAF/);
const attrs = liteon.ata_smart_attributes.table;
attrs.push({id: 249, name: 'Unknown_Attribute', raw: {value: 28254}});
assert.match(show(liteon), /NAND 写入\(推测\): 30\.34 TB .*WAF\(推测\): 1\.224/);
assert.doesNotMatch(show({...liteon, model_name: 'Other SSD'}), /NAND|WAF/);
attrs[0].raw.value = 0;
assert.match(show(conflict), /累计写入: 0\.00 GB/);
assert.match(show(liteon), /WAF\(推测\): —/);
attrs.shift();
assert.match(show(conflict), /累计读取: 25\.20 TB .*累计写入: 1\.11 TB/);
assert.match(show(liteon), /WAF\(推测\): —/);

disk.io.time++;
disk.io.counters = [2,2048,1,1,4096,11];
assert.match(html(disk), /color:#2684d9">1.00 MiB.*color:green">0.50 ms.*color:#a060d0">2.00 MiB.*color:red">11.00 ms/);
assert.match(html({smart_status: {passed: false}}), /color:red">警告!/);
assert.match(html(conflict), /color:#2684d9">25.20 TB.*color:#a060d0">1.11 TB.*color:#158c88">30.34 TB/);
