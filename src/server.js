import "dotenv/config";
import app from "./app.js";
import { disconnect } from "./db.js";
const port=Number(process.env.PORT)||3000;
const server=app.listen(port,()=>console.log(`Tails We Love API запущено на порту ${port}`));
async function shutdown(){server.close(async()=>{await disconnect();process.exit(0);});}
process.on("SIGTERM",shutdown);process.on("SIGINT",shutdown);
