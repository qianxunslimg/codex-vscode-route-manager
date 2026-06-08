#!/usr/bin/env python3
import argparse
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
import urllib.parse
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


HOP_BY_HOP_HEADERS = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
}


def parse_csv(value):
    return {item.strip() for item in value.split(",") if item.strip()}


def compact_log_text(value, limit=800):
    text = value.decode("utf-8", "replace") if isinstance(value, bytes) else str(value)
    text = " ".join(text.split())
    if len(text) > limit:
        return text[:limit] + "..."
    return text


def compact_value(value, limit=180):
    if value is None:
        return None
    text = " ".join(str(value).split())
    if len(text) > limit:
        return text[:limit] + "..."
    return text


def deep_find_first(mapping, keys):
    if isinstance(mapping, dict):
        for key in keys:
            value = mapping.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
        for value in mapping.values():
            found = deep_find_first(value, keys)
            if found:
                return found
    elif isinstance(mapping, list):
        for value in mapping:
            found = deep_find_first(value, keys)
            if found:
                return found
    return None


def estimate_input_shape(value):
    if isinstance(value, str):
        return {"type": "string", "chars": len(value)}
    if isinstance(value, list):
        summary = {"type": "list", "items": len(value)}
        roles = []
        content_parts = 0
        content_chars = 0
        for item in value:
            if isinstance(item, dict):
                role = item.get("role")
                if role:
                    roles.append(str(role))
                content = item.get("content")
                if isinstance(content, str):
                    content_parts += 1
                    content_chars += len(content)
                elif isinstance(content, list):
                    content_parts += len(content)
                    for part in content:
                        if isinstance(part, dict):
                            text = part.get("text") or part.get("input_text") or part.get("output_text")
                            if isinstance(text, str):
                                content_chars += len(text)
                        elif isinstance(part, str):
                            content_chars += len(part)
        if roles:
            summary["roles"] = sorted(set(roles))
        if content_parts:
            summary["content_parts"] = content_parts
            summary["content_chars"] = content_chars
        return summary
    if isinstance(value, dict):
        return {"type": "object", "keys": sorted(str(key) for key in value.keys())[:20]}
    return {"type": type(value).__name__}


def summarize_usage(usage):
    if not isinstance(usage, dict):
        return None
    summary = {}
    for source_key, target_key in (
        ("input_tokens", "input_tokens"),
        ("output_tokens", "output_tokens"),
        ("total_tokens", "total_tokens"),
        ("prompt_tokens", "input_tokens"),
        ("completion_tokens", "output_tokens"),
    ):
        value = usage.get(source_key)
        if isinstance(value, (int, float)):
            summary[target_key] = value
    if "total_tokens" not in summary:
        input_tokens = summary.get("input_tokens")
        output_tokens = summary.get("output_tokens")
        if isinstance(input_tokens, (int, float)) and isinstance(output_tokens, (int, float)):
            summary["total_tokens"] = input_tokens + output_tokens
    return summary or usage


class StreamStats:
    def __init__(self, json_capture_limit=2 * 1024 * 1024):
        self.response_bytes = 0
        self.sample = bytearray()
        self.json_buffer = bytearray()
        self.json_capture_limit = json_capture_limit
        self.json_truncated = False
        self.usage = None
        self.final_id = None
        self.final_model = None
        self.last_event = None
        self._sse_buffer = ""

    def observe(self, chunk):
        self.response_bytes += len(chunk)
        if len(self.sample) < 1200:
            self.sample.extend(chunk[:1200 - len(self.sample)])
        if len(self.json_buffer) < self.json_capture_limit:
            self.json_buffer.extend(chunk[:self.json_capture_limit - len(self.json_buffer)])
        else:
            self.json_truncated = True
        self._observe_sse(chunk)

    def _observe_sse(self, chunk):
        text = chunk.decode("utf-8", "replace")
        self._sse_buffer += text
        while "\n\n" in self._sse_buffer:
            block, self._sse_buffer = self._sse_buffer.split("\n\n", 1)
            self._observe_sse_block(block)
        if len(self._sse_buffer) > 65536:
            self._sse_buffer = self._sse_buffer[-8192:]

    def _observe_sse_block(self, block):
        event_name = None
        data_lines = []
        for raw_line in block.replace("\r\n", "\n").split("\n"):
            line = raw_line.strip()
            if line.startswith("event:"):
                event_name = line[6:].strip()
            elif line.startswith("data:"):
                data_lines.append(line[5:].strip())
        if event_name:
            self.last_event = event_name
        if not data_lines:
            return
        data = "\n".join(data_lines)
        if data == "[DONE]":
            return
        try:
            payload = json.loads(data)
        except Exception:
            return
        self._observe_payload(payload)

    def _observe_payload(self, payload):
        if not isinstance(payload, dict):
            return
        usage = payload.get("usage")
        if isinstance(usage, dict):
            self.usage = summarize_usage(usage)
        response = payload.get("response")
        if isinstance(response, dict):
            usage = response.get("usage")
            if isinstance(usage, dict):
                self.usage = summarize_usage(usage)
            if response.get("id"):
                self.final_id = str(response.get("id"))
            if response.get("model"):
                self.final_model = str(response.get("model"))
        if payload.get("id"):
            self.final_id = str(payload.get("id"))
        if payload.get("model"):
            self.final_model = str(payload.get("model"))

    def finalize_json(self):
        if not self.json_buffer or self.json_truncated:
            return
        try:
            payload = json.loads(self.json_buffer.decode("utf-8"))
        except Exception:
            return
        self._observe_payload(payload)


class ToolStrippingProxy(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    upstream = urllib.parse.urlparse(os.environ.get("UPSTREAM_BASE_URL", "https://api.openai.com/v1"))
    strip_tools = parse_csv(
        os.environ.get(
            "STRIP_RESPONSE_TOOLS",
            "image_generation",
        )
    )
    upstream_timeout_seconds = float(os.environ.get("UPSTREAM_TIMEOUT_SECONDS", "300"))

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.log_date_time_string(), fmt % args))

    def do_GET(self):
        self._proxy()

    def do_POST(self):
        self._proxy()

    def do_PUT(self):
        self._proxy()

    def do_PATCH(self):
        self._proxy()

    def do_DELETE(self):
        self._proxy()

    def _read_body(self):
        content_length = self.headers.get("Content-Length")
        if not content_length:
            return b""
        return self.rfile.read(int(content_length))

    def _filtered_body(self, body):
        filter_result = {"removed_tools": [], "removed_count": 0}
        if self.command != "POST" or not self.path.rstrip("/").endswith("/responses"):
            return body, filter_result

        content_type = self.headers.get("Content-Type", "")
        if "application/json" not in content_type:
            return body, filter_result

        try:
            payload = json.loads(body.decode("utf-8"))
        except Exception as exc:
            self.log_message("无法解析请求 JSON，保持原样转发：%s", exc)
            return body, filter_result

        tools = payload.get("tools")
        if not isinstance(tools, list):
            return body, filter_result

        before = len(tools)
        removed_tools = sorted({
            str(tool.get("type"))
            for tool in tools
            if isinstance(tool, dict) and tool.get("type") in self.strip_tools
        })
        payload["tools"] = [
            tool for tool in tools
            if not (isinstance(tool, dict) and tool.get("type") in self.strip_tools)
        ]
        removed = before - len(payload["tools"])
        filter_result = {"removed_tools": removed_tools, "removed_count": removed}

        return json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), filter_result

    def _responses_request_summary(self, body):
        if self.command != "POST" or not self.path.rstrip("/").endswith("/responses"):
            return {}

        content_type = self.headers.get("Content-Type", "")
        if "application/json" not in content_type:
            return {"content_type": compact_value(content_type), "parse_status": "non-json"}

        try:
            payload = json.loads(body.decode("utf-8"))
        except Exception as exc:
            return {"parse_status": "invalid-json", "error": compact_log_text(exc, 180)}

        tools = payload.get("tools")
        tool_types = []
        if isinstance(tools, list):
            tool_types = sorted({
                str(tool.get("type"))
                for tool in tools
                if isinstance(tool, dict) and tool.get("type")
            })
        summary = {
            "model": payload.get("model"),
            "stream": payload.get("stream"),
            "tool_types": tool_types,
            "input": estimate_input_shape(payload.get("input")),
        }
        conversation_title = (
            payload.get("conversation_title")
            or payload.get("title")
            or deep_find_first(
                payload.get("metadata"),
                {
                    "conversation_title",
                    "chat_title",
                    "thread_title",
                    "title",
                    "name",
                },
            )
        )
        conversation_id = (
            payload.get("conversation_id")
            or payload.get("thread_id")
            or payload.get("session_id")
            or deep_find_first(
                payload.get("metadata"),
                {"conversation_id", "thread_id", "session_id", "chat_id"},
            )
        )
        instructions = payload.get("instructions")
        if isinstance(instructions, str):
            summary["instructions_chars"] = len(instructions)
        if conversation_title:
            summary["conversation_title"] = compact_value(conversation_title)
        if conversation_id:
            summary["conversation_id"] = compact_value(conversation_id)
        if "reasoning" in payload and isinstance(payload["reasoning"], dict):
            summary["reasoning_keys"] = sorted(str(key) for key in payload["reasoning"].keys())
        return summary

    @staticmethod
    def _header_value(headers, candidates):
        lower_candidates = {candidate.lower() for candidate in candidates}
        for key, value in headers.items():
            if key.lower() in lower_candidates and value:
                return compact_value(value)
        return None

    def _request_context(self, body, request_id, filtered_info):
        summary = self._responses_request_summary(body)
        conversation_title = summary.get("conversation_title") if isinstance(summary, dict) else None
        conversation_id = summary.get("conversation_id") if isinstance(summary, dict) else None
        header_title = self._header_value(
            self.headers,
            {
                "x-codex-conversation-title",
                "x-conversation-title",
                "openai-conversation-title",
            },
        )
        header_conversation_id = self._header_value(
            self.headers,
            {
                "x-codex-conversation-id",
                "x-conversation-id",
                "openai-conversation-id",
                "chatgpt-conversation-id",
            },
        )
        context = {
            "request_id": request_id,
            "method": self.command,
            "path": self.path,
            "upstream": self._upstream_url(),
            "request_bytes": len(body),
            "strip_tools": sorted(self.strip_tools),
            "removed_tools": filtered_info.get("removed_tools", []),
            "removed_count": filtered_info.get("removed_count", 0),
            "summary": summary,
        }
        if header_title and not conversation_title:
            context["conversation_title"] = header_title
        elif conversation_title:
            context["conversation_title"] = conversation_title
        if header_conversation_id and not conversation_id:
            context["conversation_id"] = header_conversation_id
        elif conversation_id:
            context["conversation_id"] = conversation_id
        return context

    def _log_json(self, event, **fields):
        record = {
            "event": event,
            "ts": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            **fields,
        }
        self.log_message("%s", json.dumps(record, ensure_ascii=False, separators=(",", ":")))

    def _upstream_path(self):
        upstream_prefix = self.upstream.path.rstrip("/")
        request_path = self.path if self.path.startswith("/") else "/" + self.path
        if upstream_prefix and request_path.startswith(upstream_prefix + "/"):
            return request_path
        return upstream_prefix + request_path

    def _upstream_url(self):
        return f"{self.upstream.scheme}://{self.upstream.netloc}{self._upstream_path()}"

    @staticmethod
    def _curl_config_quote(value):
        return '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'

    @classmethod
    def _curl_config(cls, headers):
        config_lines = []
        for key, value in headers.items():
            header_line = f"{key}: {value}"
            if "\r" in header_line or "\n" in header_line:
                raise ValueError(f"Unsupported newline in request header {key!r}")
            config_lines.append(f"header = {cls._curl_config_quote(header_line)}")
        if not config_lines:
            return b""
        return ("\n".join(config_lines) + "\n").encode("utf-8")

    def _curl_command(self, body, config_fd):
        curl_cmd = [
            "curl",
            "-sS",
            "-N",
            "--http1.1",
            "--connect-timeout",
            "30",
            "--suppress-connect-headers",
            "-i",
        ]
        if config_fd is not None:
            curl_cmd.extend(["--config", f"/dev/fd/{config_fd}"])
        curl_cmd.extend([
            "-X",
            self.command,
            self._upstream_url(),
        ])
        if self.upstream_timeout_seconds > 0:
            curl_cmd.extend(["--max-time", str(self.upstream_timeout_seconds)])
        if body or self.command in {"POST", "PUT", "PATCH"}:
            curl_cmd.extend(["--data-binary", "@-"])
        return curl_cmd

    def _start_curl(self, body, headers):
        curl_config = self._curl_config(headers)
        config_file = None
        config_fd = None
        pass_fds = ()
        if curl_config:
            config_file = tempfile.TemporaryFile()
            config_file.write(curl_config)
            config_file.flush()
            config_file.seek(0)
            config_fd = config_file.fileno()
            pass_fds = (config_fd,)

        try:
            proc = subprocess.Popen(
                self._curl_command(body, config_fd),
                stdin=subprocess.PIPE if body or self.command in {"POST", "PUT", "PATCH"} else subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                pass_fds=pass_fds,
            )
        finally:
            if config_file is not None:
                config_file.close()
        if proc.stdin is not None:
            try:
                if body:
                    proc.stdin.write(body)
                proc.stdin.close()
            except BrokenPipeError:
                pass
        return proc

    @staticmethod
    def _split_first_header_block(buffer):
        candidates = []
        for delimiter in (b"\r\n\r\n", b"\n\n"):
            index = buffer.find(delimiter)
            if index >= 0:
                candidates.append((index, len(delimiter)))
        if not candidates:
            return None
        index, delimiter_size = min(candidates, key=lambda item: item[0])
        return buffer[:index], buffer[index + delimiter_size:]

    @staticmethod
    def _parse_header_lines(header_block):
        return header_block.decode("iso-8859-1", "replace").splitlines()

    @staticmethod
    def _parse_status(header_lines):
        status_line = next((line for line in header_lines if line.startswith("HTTP/")), "")
        status_parts = status_line.split(" ", 2)
        status = int(status_parts[1]) if len(status_parts) > 1 and status_parts[1].isdigit() else 502
        reason = status_parts[2] if len(status_parts) > 2 else ""
        return status, reason

    @staticmethod
    def _is_proxy_connect_header(status, reason):
        return status == 200 and reason.lower() == "connection established"

    @staticmethod
    def _terminate_process(proc):
        if proc is None:
            return
        if proc.poll() is None:
            proc.kill()
        proc.wait()

    def _read_response_header(self, proc):
        if proc.stdout is None:
            raise RuntimeError("curl stdout pipe is not available")

        buffer = b""
        while True:
            chunk = os.read(proc.stdout.fileno(), 4096)
            if not chunk:
                return_code = proc.wait()
                stderr = proc.stderr.read() if proc.stderr is not None else b""
                message = stderr.decode("utf-8", "replace").strip()
                raise RuntimeError(
                    message
                    or f"curl exited before upstream response headers, code={return_code}"
                )
            buffer += chunk

            while True:
                split_result = self._split_first_header_block(buffer)
                if split_result is None:
                    break
                header_block, buffer = split_result
                header_lines = self._parse_header_lines(header_block)
                status, reason = self._parse_status(header_lines)
                if 100 <= status < 200 or self._is_proxy_connect_header(status, reason):
                    continue
                return header_lines, buffer

    def _stream_response_body(self, proc, first_body_chunk, stats):
        curl_error = None
        curl_return_code = 0
        try:
            if first_body_chunk:
                stats.observe(first_body_chunk)
                self.wfile.write(first_body_chunk)
                self.wfile.flush()

            if proc.stdout is None:
                return {"curl_return_code": curl_return_code, "curl_error": curl_error}

            while True:
                chunk = os.read(proc.stdout.fileno(), 8192)
                if not chunk:
                    break
                stats.observe(chunk)
                self.wfile.write(chunk)
                self.wfile.flush()
        except BrokenPipeError:
            self._terminate_process(proc)
            return {"curl_return_code": None, "curl_error": "client disconnected"}

        curl_return_code = proc.wait()
        if curl_return_code != 0:
            stderr = proc.stderr.read() if proc.stderr is not None else b""
            curl_error = stderr.decode("utf-8", "replace").strip() or f"curl 退出码 {curl_return_code}"
        stats.finalize_json()
        return {"curl_return_code": curl_return_code, "curl_error": curl_error}

    @staticmethod
    def _last_header_block(header_bytes):
        normalized = header_bytes.replace(b"\r\n", b"\n")
        blocks = [block for block in normalized.split(b"\n\n") if block.startswith(b"HTTP/")]
        return blocks[-1] if blocks else normalized

    def _proxy(self):
        request_id = uuid.uuid4().hex[:12]
        started_at = time.monotonic()
        body, filter_info = self._filtered_body(self._read_body())
        request_context = self._request_context(body, request_id, filter_info)
        self._log_json("request_start", **request_context)
        headers = {
            key: value
            for key, value in self.headers.items()
            if key.lower() not in HOP_BY_HOP_HEADERS
            and key.lower()
            not in {
                "accept-encoding",
                "content-length",
                "host",
                "user-agent",
            }
        }
        if body:
            headers["Content-Length"] = str(len(body))
        else:
            headers.pop("Content-Length", None)

        proc = None
        try:
            proc = self._start_curl(body, headers)
            header_lines, first_body_chunk = self._read_response_header(proc)
            status, reason = self._parse_status(header_lines)
            stats = StreamStats()

            self.send_response(status, reason)
            for line in header_lines:
                if not line or line.startswith("HTTP/") or ":" not in line:
                    continue
                key, value = line.split(":", 1)
                if key.lower() in HOP_BY_HOP_HEADERS or key.lower() == "content-length":
                    continue
                self.send_header(key, value.strip())
            self.send_header("Connection", "close")
            self.end_headers()
            curl_result = self._stream_response_body(proc, first_body_chunk, stats)
            duration_ms = round((time.monotonic() - started_at) * 1000)
            finish_context = {
                **request_context,
                "status": status,
                "reason": reason,
                "duration_ms": duration_ms,
                "response_bytes": stats.response_bytes,
                "usage": stats.usage,
                "response_id": stats.final_id,
                "response_model": stats.final_model,
                "last_event": stats.last_event,
                "curl_return_code": curl_result.get("curl_return_code"),
            }
            if curl_result.get("curl_error"):
                finish_context["curl_error"] = compact_log_text(curl_result["curl_error"], 500)
            if status >= 400:
                finish_context["response_sample"] = compact_log_text(bytes(stats.sample))
            self._log_json("request_finish", **finish_context)
        except Exception as exc:
            self._terminate_process(proc)
            self._log_json(
                "request_error",
                **request_context,
                duration_ms=round((time.monotonic() - started_at) * 1000),
                error=compact_log_text(exc, 500),
            )
            error = json.dumps({"error": str(exc)}).encode("utf-8")
            self.send_response(502)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(error)))
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(error)
        finally:
            self.close_connection = True


def daemonize(log_path):
    pid = os.fork()
    if pid:
        return pid

    os.setsid()
    second_pid = os.fork()
    if second_pid:
        os._exit(0)

    with open("/dev/null", "rb", buffering=0) as stdin, open(log_path, "ab", buffering=0) as log:
        os.dup2(stdin.fileno(), sys.stdin.fileno())
        os.dup2(log.fileno(), sys.stdout.fileno())
        os.dup2(log.fileno(), sys.stderr.fileno())

    return None


def stop(pid_path):
    try:
        with open(pid_path, "r", encoding="utf-8") as pid_file:
            pid = int(pid_file.read().strip())
    except FileNotFoundError:
        print("代理未运行")
        return

    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
    try:
        os.unlink(pid_path)
    except FileNotFoundError:
        pass
    print(f"已停止代理进程号 {pid}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=18765)
    parser.add_argument("--daemon", action="store_true")
    parser.add_argument("--stop", action="store_true")
    parser.add_argument("--pid-file", required=True)
    parser.add_argument("--log-file")
    args = parser.parse_args()

    if args.stop:
        stop(args.pid_file)
        return
    if not args.log_file:
        parser.error("--log-file is required unless --stop is used")

    if args.daemon:
        parent_pid = daemonize(args.log_file)
        if parent_pid:
            print(f"已启动代理管理进程号 {parent_pid}；守护进程的进程号文件：{args.pid_file}")
            return

    server = ThreadingHTTPServer((args.host, args.port), ToolStrippingProxy)
    with open(args.pid_file, "w", encoding="utf-8") as pid_file:
        pid_file.write(str(os.getpid()))
    print(
        f"监听地址 http://{args.host}:{args.port}，上游地址={ToolStrippingProxy.upstream.geturl()}，"
        f"移除工具={','.join(sorted(ToolStrippingProxy.strip_tools))}",
        flush=True,
    )
    server.serve_forever()


if __name__ == "__main__":
    main()
