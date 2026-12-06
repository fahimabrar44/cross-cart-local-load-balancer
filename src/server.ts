import 'dotenv/config';
import http from 'node:http';
import { ConfigError, loadConfig, type Config } from './config.js';
import { createGateway } from './app.js';

function failStartup(message: string): never {
  process.stderr.write(`${JSON.stringify({ level: 'fatal', message })}\n`);
  process.exit(1);
}

let config: Config;
try {
  config = loadConfig(process.env);
} catch (error) {
  if (error instanceof ConfigError) {
    failStartup(error.message);
  }
  failStartup('Failed to load gateway configuration');
}

const gateway = createGateway(config);
const server = http.createServer(gateway.app);
server.keepAliveTimeout = config.keepAliveTimeoutMs;
server.headersTimeout = config.headersTimeoutMs;
server.requestTimeout = 300_000;

server.on('clientError', (error, socket) => {
  gateway.logger.warn(
    { error: error.message },
    'client_connection_error'
  );
  if (socket.writable) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  } else {
    socket.destroy();
  }
});

let shuttingDown = false;
let forced = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    if (!forced) {
      forced = true;
      gateway.logger.error({ signal }, 'shutdown_forced_second_signal');
      server.closeAllConnections();
    }
    return;
  }
  shuttingDown = true;
  gateway.beginShutdown();
  gateway.logger.info({ signal }, 'shutdown_signal_received');

  const forceTimer = setTimeout(() => {
    if (!forced) {
      forced = true;
      gateway.logger.error(
        { timeoutMs: config.shutdownTimeoutMs },
        'shutdown_grace_period_expired'
      );
      server.closeAllConnections();
    }
  }, config.shutdownTimeoutMs);
  forceTimer.unref();

  server.close((error) => {
    clearTimeout(forceTimer);
    void gateway
      .shutdown()
      .catch((shutdownError: unknown) => {
        gateway.logger.error(
          {
            error:
              shutdownError instanceof Error
                ? shutdownError.message
                : 'unknown error'
          },
          'shutdown_cleanup_failed'
        );
      })
      .finally(() => {
        if (error) {
          gateway.logger.error({ error: error.message }, 'http_server_close_failed');
          process.exitCode = 1;
        }
        process.exit(process.exitCode ?? 0);
      });
  });
  server.closeIdleConnections();
}

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('uncaughtException', (error) => {
  gateway.logger.fatal(
    { error: error.message, stack: error.stack },
    'uncaught_exception'
  );
  void shutdown('uncaughtException');
});

process.on('unhandledRejection', (reason) => {
  gateway.logger.error(
    {
      error: reason instanceof Error ? reason.message : String(reason),
      stack: reason instanceof Error ? reason.stack : undefined
    },
    'unhandled_rejection'
  );
});

server.on('error', (error) => {
  gateway.logger.fatal({ error: error.message }, 'http_server_error');
  process.exit(1);
});

void gateway
  .initialize()
  .then(() => {
    server.listen(config.port, '0.0.0.0', () => {
      gateway.start();
      gateway.logger.info(
        {
          port: config.port,
          environment: config.nodeEnv,
          publicBaseUrl: config.publicBaseUrl,
          mongo: gateway.mongo?.status ?? null
        },
        'gateway_listening'
      );
    });
  })
  .catch((error: unknown) => {
    failStartup(
      error instanceof Error
        ? `Gateway initialization failed: ${error.message}`
        : 'Gateway initialization failed'
    );
  });
