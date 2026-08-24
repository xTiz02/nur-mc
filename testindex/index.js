import mineflayer from "mineflayer";
import config from "../util/constants.js";
import { pathfinder } from "mineflayer-pathfinder";
import { builder, Build  } from "mineflayer-schem";
import { Schematic } from 'prismarine-schematic';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schemPath = path.join(__dirname, '../schemas/');

const bot = mineflayer.createBot({
  host: 'localhost',
  port: config.MINECRAFT_PORT,
  username: config.BOT_USERNAME,
  version: '1.20' // Change according to your server
});

bot.loadPlugin(pathfinder);
bot.loadPlugin(builder);

bot.once('spawn', async () => {
  const schematic = await Schematic.read(
    await fs.readFile(path.join(schemPath, 'mcedit4.schem')),
    bot.version
  );

  console.log('Schematic keys:', Object.keys(schematic));
  console.log('width/height/length:', schematic.width, schematic.height, schematic.length);
  console.log('size:', schematic.size);
  console.log('palette:', schematic.palette);
  console.log('blocks type:', typeof schematic.blocks, Array.isArray(schematic.blocks));
  console.log('blocks sample:', schematic.blocks?.slice ? schematic.blocks.slice(0, 10) : schematic.blocks);
  console.log('Block is function?', typeof schematic.Block);
  while (!bot.entity.onGround) await new Promise(r => setTimeout(r, 100));

  const build = new Build(schematic, bot.world, bot.entity.position.floored(), bot);

  const options = {
    buildSpeed: 1.0,
    onError: 'pause',
    retryCount: 3,
    useNearestChest: true,
    bots: [bot]
  };

  bot.on('builder_progress', (progress) => {
    const percent = Math.floor((progress.completed / progress.total) * 100);
    console.log(`Progress: ${percent}% (${progress.completed}/${progress.total})`);
  });

  bot.on('builder_error', (error) => {
    console.error('Error:', error.message);
  });

  bot.on('builder_finished', () => {
    console.log('Build finished!');
  });

  await bot.builder.build(build, options);
});