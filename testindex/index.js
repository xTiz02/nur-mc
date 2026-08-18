// import mineflayer from "mineflayer";
// import config from "../util/constants";
// import { pathfinder } from "mineflayer-pathfinder";
// import { builder } from "mineflayer-schem";
// import { Schematic } from 'prismarine-schematic';
// import fs from 'fs';
// import path from 'path';


// const bot = mineflayer.createBot({
//   host: 'localhost',
//   port: config.MINECRAFT_PORT,
//   username: config.BOT_USERNAME,
//   version: '1.20' // Change according to your server
// });

// bot.loadPlugin(pathfinder);
// bot.loadPlugin(builder);

// bot.once('spawn', async () => {
//   const schematic = await Schematic.read(
//     await fs.readFile(path.resolve(__dirname, './schemas/mcedit.schem')),
//     bot.version
//   );

//   while (!bot.entity.onGround) await new Promise(r => setTimeout(r, 100));

//   const build = new Build(schematic, bot.world, bot.entity.position.floored());

//   const options = {
//     buildSpeed: 1.0,
//     onError: 'pause',
//     retryCount: 3,
//     useNearestChest: true,
//     bots: [bot]
//   };

//   bot.on('builder_progress', (progress) => {
//     const percent = Math.floor((progress.completed / progress.total) * 100);
//     console.log(`Progress: ${percent}% (${progress.completed}/${progress.total})`);
//   });

//   bot.on('builder_error', (error) => {
//     console.error('Error:', error.message);
//   });

//   bot.on('builder_finished', () => {
//     console.log('Build finished!');
//   });

//   await bot.builder.build(build, options);
// });