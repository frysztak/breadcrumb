import http from "node:http";

const port = Number(process.env.PORT ?? 3000);

const server = http.createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/plain" });
  res.end("breadcrumb api\n");
});

server.listen(port, () => {
  console.log(`api listening on http://localhost:${port}`);
});
