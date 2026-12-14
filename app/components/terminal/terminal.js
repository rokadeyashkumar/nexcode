'use client';

import { useEffect, useRef } from 'react';
import { Terminal } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import 'xterm/css/xterm.css';
import styles from './terminal.module.scss';

const RUN_TIMEOUT_MS = 5000;
const PROMPT = '\x1b[1;32m$ \x1b[0m';
const RED = '\x1b[31m';
const GREEN = '\x1b[32m';
const CYAN = '\x1b[36m';
const RESET = '\x1b[0m';

// This function runs inside a Web Worker. It has no access to the page,
// cookies, or your app, so user code is sandboxed.
function workerMain() {
  function fmt(v) {
    if (typeof v === 'string') return v;
    if (typeof v === 'function') return '[Function]';
    try {
      const s = JSON.stringify(v);
      return s === undefined ? String(v) : s;
    } catch (_) {
      return String(v);
    }
  }

  self.onmessage = function (e) {
    const code = e.data.code;
    const mode = e.data.mode;

    function send(type, args) {
      self.postMessage({ type: type, text: args.map(fmt).join(' ') });
    }

    const fakeConsole = {
      log: function () { send('out', Array.prototype.slice.call(arguments)); },
      info: function () { send('out', Array.prototype.slice.call(arguments)); },
      warn: function () { send('err', Array.prototype.slice.call(arguments)); },
      error: function () { send('err', Array.prototype.slice.call(arguments)); },
    };

    try {
      // Direct eval inside this function, so `console` points to fakeConsole.
      const result = new Function('console', 'return eval(arguments[1]);')(fakeConsole, code);
      if (mode === 'expr' && result !== undefined) send('out', [result]);
    } catch (err) {
      self.postMessage({
        type: 'err',
        text: String(err && err.name) + ': ' + String(err && err.message),
      });
    }

    self.postMessage({ type: 'done' });
  };
}

const WORKER_SOURCE = '(' + workerMain.toString() + ')()';

function runInWorker(code, mode, onOutput) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
    const worker = new Worker(url);
    let timer = null;

    const finish = () => {
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(url);
      resolve();
    };

    timer = setTimeout(() => {
      onOutput('err', 'Stopped: code ran longer than ' + RUN_TIMEOUT_MS / 1000 + ' seconds.');
      finish();
    }, RUN_TIMEOUT_MS);

    worker.onmessage = (e) => {
      if (e.data.type === 'done') finish();
      else onOutput(e.data.type, e.data.text);
    };

    worker.onerror = (e) => {
      onOutput('err', e.message || 'Error in code');
      finish();
    };

    worker.postMessage({ code, mode });
  });
}

export default function TerminalComponent({ onClose, getCode }) {
  const containerRef = useRef(null);
  const getCodeRef = useRef(getCode);
  getCodeRef.current = getCode;

  useEffect(() => {
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: 'JetBrains Mono, monospace',
      theme: {
        background: '#1a1a1a',
        foreground: '#e8e8e8',
        cursor: '#e8e8e8',
      },
    });

    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(containerRef.current);
    try { fit.fit(); } catch (_) {}

    let line = '';
    let busy = false;
    const history = [];
    let histIdx = 0;

    const prompt = () => term.write(PROMPT);

    const print = (type, text) => {
      const color = type === 'err' ? RED : '';
      String(text)
        .split('\n')
        .forEach((l) => term.writeln(color + l + RESET));
    };

    const replaceLine = (text) => {
      term.write('\r\x1b[K' + PROMPT + text);
      line = text;
    };

    const showHelp = () => {
      print('out', 'Commands:');
      print('out', '  node <code>   run a quick expression, e.g.  node 2 + 3');
      print('out', '  run           run the code in your editor');
      print('out', '  echo <text>   print text');
      print('out', '  whoami        show current user');
      print('out', '  clear         clear the screen');
      print('out', '  help          show this list');
    };

    async function runCode(code, mode) {
      if (!code.trim()) {
        print('err', 'Nothing to run. Write some code in the editor first.');
        return;
      }
      busy = true;
      await runInWorker(code, mode, print);
      busy = false;
    }

    async function execute(cmd) {
      const space = cmd.indexOf(' ');
      const name = (space === -1 ? cmd : cmd.slice(0, space)).toLowerCase();
      const args = space === -1 ? '' : cmd.slice(space + 1).trim();

      if (name === 'help') return showHelp();
      if (name === 'clear') return term.clear();
      if (name === 'echo') return print('out', args);
      if (name === 'whoami') return print('out', 'dev');

      if (name === 'run') {
        const code = getCodeRef.current ? getCodeRef.current() : '';
        return runCode(code, 'file');
      }

      if (name === 'node') {
        if (!args) return print('err', 'Usage: node <javascript>   e.g.  node 2 + 3');
        return runCode(args, 'expr');
      }

      print('err', 'Command not found: ' + name + '. Type help.');
    }

    term.writeln(GREEN + 'NexCode Terminal' + RESET);
    term.writeln('Try: ' + CYAN + 'node 2 + 3' + RESET + ', or type ' + CYAN + 'run' + RESET + ' to run your editor code.');
    term.writeln('Type ' + CYAN + 'help' + RESET + ' to see all commands.');
    prompt();

    term.onData(async (data) => {
      if (busy) return;

      if (data === '\r') {
        term.write('\r\n');
        const cmd = line.trim();
        line = '';
        if (cmd) {
          history.push(cmd);
          histIdx = history.length;
          await execute(cmd);
        }
        prompt();
        return;
      }

      if (data === '\x7f') {
        if (line.length > 0) {
          line = line.slice(0, -1);
          term.write('\b \b');
        }
        return;
      }

      if (data === '\x03') {
        term.write('^C\r\n');
        line = '';
        prompt();
        return;
      }

      if (data === '\x1b[A') {
        if (histIdx > 0) {
          histIdx -= 1;
          replaceLine(history[histIdx]);
        }
        return;
      }

      if (data === '\x1b[B') {
        if (histIdx < history.length) {
          histIdx += 1;
          replaceLine(history[histIdx] ?? '');
        }
        return;
      }

      if (data.startsWith('\x1b')) return;

      const printable = data.replace(/[\r\n]/g, '');
      if (printable) {
        line += printable;
        term.write(printable);
      }
    });

    const ro = new ResizeObserver(() => {
      try { fit.fit(); } catch (_) {}
    });
    ro.observe(containerRef.current);

    return () => {
      ro.disconnect();
      term.dispose();
    };
  }, []);

  return (
    <div className={styles.terminalContainer}>
      <div className={styles.terminalHeader}>
        <div className={styles.terminalControls}>
          <span className={styles.controlBtn} onClick={onClose} title="Close terminal">
            ✕
          </span>
        </div>
        <span className={styles.terminalTitle}>Terminal</span>
        <span className={styles.terminalStatus}>● Ready</span>
      </div>
      <div className={styles.terminalBody}>
        <div ref={containerRef} className={styles.terminal} />
      </div>
    </div>
  );
}