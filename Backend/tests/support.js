// Shared test setup: a throwaway database and a running copy of the app.
//
// Tests never touch the database in MONGO_URI. They use TEST_MONGO_URI when
// it is set; otherwise they start a local `mongod` (found via MONGOD_PATH,
// the PATH, or the default Windows install folder) on a free port with a
// temporary data directory that is deleted afterwards.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import mongoose from "mongoose";

const getFreePort = () =>
  new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

const findMongod = () => {
  if (process.env.MONGOD_PATH) return process.env.MONGOD_PATH;
  const lookup = spawnSync(process.platform === "win32" ? "where" : "which", [
    "mongod",
  ]);
  if (lookup.status === 0) {
    return lookup.stdout.toString().split(/\r?\n/)[0].trim();
  }
  const windowsRoot = "C:/Program Files/MongoDB/Server";
  if (fs.existsSync(windowsRoot)) {
    const versions = fs.readdirSync(windowsRoot).sort().reverse();
    for (const version of versions) {
      const candidate = path.join(windowsRoot, version, "bin", "mongod.exe");
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
};

const connectWithRetry = async (uri) => {
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 1_000 });
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
};

/**
 * Starts a test database and the app. Returns the base URL and a stop()
 * function that shuts both down and deletes the temporary data.
 */
export const startTestEnvironment = async (app, databaseName) => {
  let mongodProcess;
  let mongodDataDir;
  let uri = process.env.TEST_MONGO_URI;

  if (!uri) {
    const mongodPath = findMongod();
    if (!mongodPath) {
      throw new Error(
        "No MongoDB server found for tests. Set TEST_MONGO_URI or MONGOD_PATH.",
      );
    }
    const port = await getFreePort();
    mongodDataDir = fs.mkdtempSync(path.join(os.tmpdir(), `${databaseName}-`));
    mongodProcess = spawn(
      mongodPath,
      ["--dbpath", mongodDataDir, "--port", String(port), "--bind_ip", "127.0.0.1"],
      { stdio: "ignore" },
    );
    uri = `mongodb://127.0.0.1:${port}/${databaseName}`;
  }

  await connectWithRetry(uri);
  await mongoose.connection.db.dropDatabase();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));

  const stop = async () => {
    await new Promise((resolve) => server.close(resolve));
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.db.dropDatabase();
      if (mongodProcess) {
        await mongoose.connection.db
          .admin()
          .command({ shutdown: 1 })
          .catch(() => {});
      }
      await mongoose.disconnect();
    }
    if (mongodProcess) {
      if (mongodProcess.exitCode === null) {
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            mongodProcess.kill();
            resolve();
          }, 5_000);
          mongodProcess.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      // Windows can hold mongod's files for a moment after it exits.
      try {
        fs.rmSync(mongodDataDir, {
          recursive: true,
          force: true,
          maxRetries: 10,
          retryDelay: 200,
        });
      } catch (error) {
        console.warn(`Could not remove test data folder ${mongodDataDir}: ${error.message}`);
      }
    }
  };

  return { baseUrl: `http://127.0.0.1:${server.address().port}`, stop };
};

export const clearDatabase = async () => {
  const collections = await mongoose.connection.db.collections();
  await Promise.all(collections.map((collection) => collection.deleteMany({})));
};
