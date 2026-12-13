<?php
// HestiaCP AI — Session-authenticated API & SSE proxy for inbuilt AI chat.
// Authenticates strictly via HestiaCP HESTIASID + CSRF, releases PHP session lock
// before streaming SSE, and never reads LLM API keys or HMAC signing keys directly.

declare(strict_types=1);

$TAB = "MCP";
include $_SERVER["DOCUMENT_ROOT"] . "/inc/main.php";

header("Cache-Control: no-store");
header("X-Content-Type-Options: nosniff");

// HestiaCP's stock nginx.conf sets fastcgi_intercept_errors on for 403/404/410/5xx.
// Mapping intercepted error statuses to 400 for JSON API replies keeps error payloads
// intact without editing nginx.conf (preserving HestiaCP upgrade safety).
function nginx_safe_json_status(int $status): int {
	if ($status === 403 || $status === 404 || $status === 410 || ($status >= 500 && $status <= 505)) {
		return 400;
	}
	return $status > 0 ? $status : 400;
}

function send_json(int $status, array $payload): void {
	$safeStatus = nginx_safe_json_status($status);
	if ($safeStatus !== $status && !isset($payload["httpStatus"])) {
		$payload["httpStatus"] = $status;
	}
	http_response_code($safeStatus);
	header("Content-Type: application/json; charset=utf-8");
	echo json_encode($payload);
	exit;
}

$loggedInUser = (string) ($_SESSION["user"] ?? "");
if ($loggedInUser === "" || !preg_match('/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,31}$/', $loggedInUser)) {
	send_json(401, ["ok" => false, "error" => "Not authenticated."]);
}

$chatEnabled = true;
$chatBase = "http://127.0.0.1:8788";
$panelCfgPath = "/etc/hestia-ai/panel.json";
if (is_readable($panelCfgPath)) {
	$decodedCfg = json_decode((string) file_get_contents($panelCfgPath), true);
	if (is_array($decodedCfg)) {
		if (isset($decodedCfg["chatEnabled"])) {
			$chatEnabled = (bool) $decodedCfg["chatEnabled"];
		}
		if (!empty($decodedCfg["chatUpstream"]) && is_string($decodedCfg["chatUpstream"])) {
			$candidate = rtrim($decodedCfg["chatUpstream"], "/");
			if (preg_match('#^http://(127\.0\.0\.1|localhost|\[::1\]):\d+$#i', $candidate)) {
				$chatBase = $candidate;
			}
		}
	}
}

if (!$chatEnabled) {
	send_json(404, ["ok" => false, "error" => "Inbuilt AI chat is not enabled on this server."]);
}

// Identical impersonation rule to tokens.php: admins acting as themselves get
// role="admin"; when impersonating ($_SESSION["look"]), scope strictly to that user.
$isAdminSession = (($_SESSION["userContext"] ?? "") === "admin");
$lookUser = (string) ($_SESSION["look"] ?? "");
$isImpersonating = ($isAdminSession && $lookUser !== "" && preg_match('/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,31}$/', $lookUser) === 1);
$effectiveUser = $isImpersonating ? $lookUser : $loggedInUser;
$effectiveRole = ($isAdminSession && !$isImpersonating) ? "admin" : "user";

function run_chat_helper(array $args, ?string $stdinData = null): array {
	$escaped = array_map("escapeshellarg", $args);
	$cmd = HESTIA_CMD . "v-hestia-ai-chat " . implode(" ", $escaped);

	if ($stdinData !== null) {
		$descriptors = [
			0 => ["pipe", "r"],
			1 => ["pipe", "w"],
			2 => ["pipe", "w"],
		];
		$proc = proc_open($cmd, $descriptors, $pipes);
		if (!is_resource($proc)) {
			return ["ok" => false, "error" => "Failed to invoke v-hestia-ai-chat.", "_rc" => 1];
		}
		fwrite($pipes[0], $stdinData);
		fclose($pipes[0]);
		$stdout = stream_get_contents($pipes[1]);
		$stderr = stream_get_contents($pipes[2]);
		fclose($pipes[1]);
		fclose($pipes[2]);
		$rc = proc_close($proc);
		$raw = trim((string) ($stdout !== "" ? $stdout : $stderr));
	} else {
		$output = [];
		$rc = 0;
		exec($cmd . " 2>&1", $output, $rc);
		$raw = trim(implode("\n", $output));
	}

	$decoded = json_decode($raw, true);
	if (!is_array($decoded)) {
		return ["ok" => false, "error" => $raw !== "" ? $raw : "Helper exited with code " . $rc, "_rc" => $rc];
	}
	$decoded["_rc"] = $rc;
	return $decoded;
}

function read_json_body(int $maxBytes = 262144): array {
	$raw = file_get_contents("php://input", false, null, 0, $maxBytes + 1);
	if ($raw === false || trim($raw) === "") {
		return [];
	}
	if (strlen($raw) > $maxBytes) {
		send_json(413, ["ok" => false, "error" => "Request body too large."]);
	}
	$decoded = json_decode($raw, true);
	if (!is_array($decoded)) {
		send_json(400, ["ok" => false, "error" => "Invalid JSON payload."]);
	}
	return $decoded;
}

function require_csrf_token(array $jsonBody = []): void {
	$token = (string) ($_SERVER["HTTP_X_CSRF_TOKEN"] ?? "");
	if ($token === "" && isset($_POST["token"])) {
		$token = (string) $_POST["token"];
	}
	if ($token === "" && isset($jsonBody["token"])) {
		$token = (string) $jsonBody["token"];
	}
	if (!verify_csrf(["token" => $token], true)) {
		send_json(401, ["ok" => false, "error" => "Invalid CSRF token. Reload the panel and retry."]);
	}
}

function proxy_chat_json(string $method, string $url, string $ticket, ?string $bodyJson = null): void {
	$ch = curl_init($url);
	if ($ch === false) {
		send_json(502, ["ok" => false, "error" => "Failed to initialize chat proxy."]);
	}
	$headers = [
		"X-Chat-Ticket: " . $ticket,
		"Accept: application/json",
	];
	if ($bodyJson !== null) {
		$headers[] = "Content-Type: application/json";
	}
	curl_setopt_array($ch, [
		CURLOPT_CUSTOMREQUEST => $method,
		CURLOPT_HTTPHEADER => $headers,
		CURLOPT_RETURNTRANSFER => true,
		CURLOPT_CONNECTTIMEOUT => 5,
		CURLOPT_TIMEOUT => 30,
		CURLOPT_FOLLOWLOCATION => false,
	]);
	if ($bodyJson !== null) {
		curl_setopt($ch, CURLOPT_POSTFIELDS, $bodyJson);
	}
	$resp = curl_exec($ch);
	if ($resp === false) {
		$err = curl_error($ch);
		curl_close($ch);
		send_json(502, ["ok" => false, "error" => "Chat service unavailable: " . $err]);
	}
	$status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
	curl_close($ch);
	http_response_code(nginx_safe_json_status($status > 0 ? $status : 502));
	header("Content-Type: application/json; charset=utf-8");
	echo $resp;
	exit;
}

function proxy_chat_sse(string $url, string $ticket, string $mcpToken, string $bodyJson): void {
	// Release PHP session lock immediately so other HestiaCP tabs stay responsive while streaming.
	if (session_status() === PHP_SESSION_ACTIVE) {
		session_write_close();
	}
	@set_time_limit(0);
	@ini_set("output_buffering", "off");
	@ini_set("zlib.output_compression", "0");
	while (ob_get_level() > 0) {
		@ob_end_flush();
	}

	$ch = curl_init($url);
	if ($ch === false) {
		send_json(502, ["ok" => false, "error" => "Failed to initialize streaming chat proxy."]);
	}

	$headersSent = false;
	$upstreamStatus = 200;
	$upstreamContentType = "text/event-stream; charset=utf-8";

	curl_setopt_array($ch, [
		CURLOPT_POST => true,
		CURLOPT_HTTPHEADER => [
			"Content-Type: application/json",
			"Accept: text/event-stream, application/json",
			"X-Chat-Ticket: " . $ticket,
			"X-MCP-Token: " . $mcpToken,
		],
		CURLOPT_POSTFIELDS => $bodyJson,
		CURLOPT_CONNECTTIMEOUT => 5,
		CURLOPT_TIMEOUT => 0,
		CURLOPT_FOLLOWLOCATION => false,
		CURLOPT_HEADERFUNCTION => static function ($curl, string $headerLine) use (&$upstreamStatus, &$upstreamContentType): int {
			if (preg_match('/^HTTP\/\S+\s+(\d{3})/i', $headerLine, $m)) {
				$upstreamStatus = (int) $m[1];
			} elseif (stripos($headerLine, "content-type:") === 0) {
				$upstreamContentType = trim(substr($headerLine, 13));
			}
			return strlen($headerLine);
		},
		CURLOPT_WRITEFUNCTION => static function ($curl, string $chunk) use (&$headersSent, &$upstreamStatus, &$upstreamContentType): int {
			if (!$headersSent) {
				$headersSent = true;
				$isSse = (stripos($upstreamContentType, "text/event-stream") !== false);
				http_response_code($isSse ? $upstreamStatus : nginx_safe_json_status($upstreamStatus));
				header("Content-Type: " . $upstreamContentType);
				if ($isSse) {
					header("Cache-Control: no-cache, no-store, no-transform");
					header("X-Accel-Buffering: no");
				}
			}
			echo $chunk;
			if (ob_get_level() > 0) {
				@ob_flush();
			}
			@flush();
			return strlen($chunk);
		},
	]);

	$ok = curl_exec($ch);
	if ($ok === false) {
		$err = curl_error($ch);
		curl_close($ch);
		if (!$headersSent) {
			send_json(502, ["ok" => false, "error" => "Chat stream failed: " . $err]);
		}
		echo "event: error\ndata: " . json_encode(["message" => "Stream interrupted: " . $err]) . "\n\n";
		@flush();
		exit;
	}
	curl_close($ch);
	exit;
}

$method = $_SERVER["REQUEST_METHOD"] ?? "GET";
$action = trim((string) ($_GET["action"] ?? ""));

if ($method === "GET" && ($action === "" || $action === "status")) {
	$res = run_chat_helper(["status", $effectiveUser, $effectiveRole]);
	$rc = (int) ($res["_rc"] ?? 1);
	unset($res["_rc"]);
	if ($rc !== 0 || empty($res["ok"])) {
		send_json(500, ["ok" => false, "error" => $res["error"] ?? "Failed to read chat status."]);
	}
	if ($effectiveRole === "admin") {
		$settingsRes = run_chat_helper(["get-settings", $effectiveUser]);
		if (($settingsRes["_rc"] ?? 1) === 0 && !empty($settingsRes["ok"])) {
			$res["settings"] = $settingsRes["settings"] ?? null;
			$res["availablePackages"] = $settingsRes["availablePackages"] ?? [];
		}
	}
	send_json(200, $res);
}

if ($method === "GET" && $action === "sessions") {
	$ticketRes = run_chat_helper(["mint-ticket", $effectiveUser, $effectiveRole, "readonly"]);
	if (($ticketRes["_rc"] ?? 1) !== 0 || empty($ticketRes["ok"])) {
		send_json(403, ["ok" => false, "error" => $ticketRes["error"] ?? "Chat not enabled."]);
	}
	if (session_status() === PHP_SESSION_ACTIVE) {
		session_write_close();
	}
	proxy_chat_json("GET", $chatBase . "/api/sessions", (string) $ticketRes["chatTicket"]);
}

if ($method === "GET" && $action === "session") {
	$sid = trim((string) ($_GET["id"] ?? ""));
	if (!preg_match('/^[a-f0-9]{16}$/', $sid)) {
		send_json(400, ["ok" => false, "error" => "Invalid session ID."]);
	}
	$ticketRes = run_chat_helper(["mint-ticket", $effectiveUser, $effectiveRole, "readonly"]);
	if (($ticketRes["_rc"] ?? 1) !== 0 || empty($ticketRes["ok"])) {
		send_json(403, ["ok" => false, "error" => $ticketRes["error"] ?? "Chat not enabled."]);
	}
	if (session_status() === PHP_SESSION_ACTIVE) {
		session_write_close();
	}
	proxy_chat_json("GET", $chatBase . "/api/sessions/" . $sid, (string) $ticketRes["chatTicket"]);
}

if ($method === "POST") {
	$body = read_json_body();
	require_csrf_token($body);

	if ($action === "delete_session") {
		$sid = trim((string) ($body["sessionId"] ?? ""));
		if (!preg_match('/^[a-f0-9]{16}$/', $sid)) {
			send_json(400, ["ok" => false, "error" => "Invalid session ID."]);
		}
		$ticketRes = run_chat_helper(["mint-ticket", $effectiveUser, $effectiveRole, "readonly"]);
		if (($ticketRes["_rc"] ?? 1) !== 0 || empty($ticketRes["ok"])) {
			send_json(403, ["ok" => false, "error" => $ticketRes["error"] ?? "Chat not enabled."]);
		}
		if (session_status() === PHP_SESSION_ACTIVE) {
			session_write_close();
		}
		proxy_chat_json("DELETE", $chatBase . "/api/sessions/" . $sid, (string) $ticketRes["chatTicket"]);
	}

	if ($action === "save_settings") {
		if ($effectiveRole !== "admin") {
			send_json(403, ["ok" => false, "error" => "Administrator access required."]);
		}
		unset($body["token"]);
		$res = run_chat_helper(["save-settings", $effectiveUser], (string) json_encode($body));
		$rc = (int) ($res["_rc"] ?? 1);
		unset($res["_rc"]);
		if ($rc !== 0 || empty($res["ok"])) {
			send_json(400, ["ok" => false, "error" => $res["error"] ?? "Failed to save settings."]);
		}
		send_json(200, $res);
	}

	if ($action === "test_llm") {
		if ($effectiveRole !== "admin") {
			send_json(403, ["ok" => false, "error" => "Administrator access required."]);
		}
		$ticketRes = run_chat_helper(["mint-ticket", $effectiveUser, "admin", "readonly", "admin-bypass"]);
		if (($ticketRes["_rc"] ?? 1) !== 0 || empty($ticketRes["ok"])) {
			send_json(500, ["ok" => false, "error" => $ticketRes["error"] ?? "Failed to authorize test."]);
		}
		if (session_status() === PHP_SESSION_ACTIVE) {
			session_write_close();
		}
		unset($body["token"]);
		proxy_chat_json("POST", $chatBase . "/api/test-llm", (string) $ticketRes["chatTicket"], (string) json_encode($body));
	}

	if ($action === "chat") {
		$mode = strtolower(trim((string) ($body["mode"] ?? "readonly")));
		if (!in_array($mode, ["readonly", "write", "full"], true)) {
			$mode = "readonly";
		}
		$ticketRes = run_chat_helper(["mint-ticket", $effectiveUser, $effectiveRole, $mode, "with-mcp"]);
		if (($ticketRes["_rc"] ?? 1) !== 0 || empty($ticketRes["ok"])) {
			send_json(403, ["ok" => false, "error" => $ticketRes["error"] ?? "Chat not authorized."]);
		}
		$forward = [
			"message" => (string) ($body["message"] ?? ""),
		];
		if (!empty($body["sessionId"])) {
			$forward["sessionId"] = (string) $body["sessionId"];
		}
		proxy_chat_sse(
			$chatBase . "/api/chat",
			(string) $ticketRes["chatTicket"],
			(string) $ticketRes["mcpToken"],
			(string) json_encode($forward)
		);
	}

	if ($action === "approve") {
		$mode = strtolower(trim((string) ($body["mode"] ?? "full")));
		if (!in_array($mode, ["readonly", "write", "full"], true)) {
			$mode = "readonly";
		}
		$ticketRes = run_chat_helper(["mint-ticket", $effectiveUser, $effectiveRole, $mode, "with-mcp"]);
		if (($ticketRes["_rc"] ?? 1) !== 0 || empty($ticketRes["ok"])) {
			send_json(403, ["ok" => false, "error" => $ticketRes["error"] ?? "Approval not authorized."]);
		}
		$forward = [
			"approvalId" => (string) ($body["approvalId"] ?? ""),
			"sessionId" => (string) ($body["sessionId"] ?? ""),
			"approve" => (bool) ($body["approve"] ?? false),
		];
		proxy_chat_sse(
			$chatBase . "/api/approve",
			(string) $ticketRes["chatTicket"],
			(string) $ticketRes["mcpToken"],
			(string) json_encode($forward)
		);
	}

	send_json(400, ["ok" => false, "error" => "Unsupported action."]);
}

send_json(405, ["ok" => false, "error" => "Method not allowed."]);
