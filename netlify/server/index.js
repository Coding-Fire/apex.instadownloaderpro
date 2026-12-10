
import { createAppServer } from "../../src/server.js";

const { server } = await createAppServer({
  isDev: false,
  serveStatic: false
});

// Netlify assigns this port when the server instance starts.
server.listen(Number(process.env.PORT));

export const config = {
  path: "/api/*"
};
