<?php
// HestiaCP AI — Upgrade-safe Streamable HTTP reverse proxy for hestiacp-mcp (https://<host>:2083/mcp/).
// Authenticates strictly via Authorization: Bearer hm_... (rejects internal hms_ session tokens from external callers).

declare(strict_types=1);

$method = $_SERVER["REQUEST_METHOD"] ?? "GET";
if (!in_array($method, ["POST", "GET", "DELETE", "OPTIONS"], true)) {
	http_response_code(405);
	header("Content-Type: application/json; charset=utf-8");
	echo json_encode(["ok" => false, "error" => "Method not allowed"]);
	exit;
}

if ($method === "OPTIONS") {
	http_response_code(204);
	exit;
}

$authHeader = $_SERVER["HTTP_AUTHORIZATION"] ?? "";
if ($authHeader === "" && function_exists("getallheaders")) {
	foreach (getallheaders() as $k => $v) {
		if (strcasecmp($k, "Authorization") === 0) {
			$authHeader = (string) $v;
			break;
		}
	}
}

if (!preg_match('/^Bearer\s+hm_[a-f0-9]{20,}$/i', trim($authHeader))) {
	http_response_code(401);
	header("Content-Type: application/json; charset=utf-8");
	header('WWW-Authenticate: Bearer realm="hestiacp-mcp"');
	header("Cache-Control: no-store");
	echo json_encode([
		"jsonrpc" => "2.0",
		"error" => ["code" => -32001, "message" => "Unauthorized: missing or invalid Bearer token."],
		"id" => null,
	]);
	exit;
}

$maxBody = 1048576;
$rawBody = "";
if ($method === "POST") {
	$rawBody = file_get_contents("php://input", false, null, 0, $maxBody + 1);
	if ($rawBody === false) {
		$rawBody = "";
	}
	if (strlen($rawBody) > $maxBody) {
		http_response_code(413);
		header("Content-Type: application/json; charset=utf-8");
		echo json_encode(["ok" => false, "error" => "Request body exceeds 1 MiB limit."]);
		exit;
	}
}

$upstream = "http://127.0.0.1:8787/mcp";
$panelCfgPath = "/etc/hestia-ai/panel.json";
if (is_readable($panelCfgPath)) {
	$decodedCfg = json_decode((string) file_get_contents($panelCfgPath), true);
	if (is_array($decodedCfg) && !empty($decodedCfg["mcpUpstream"]) && is_string($decodedCfg["mcpUpstream"])) {
		$candidate = $decodedCfg["mcpUpstream"];
		if (preg_match('#^http://(127\.0\.0\.1|localhost|\[::1\]):\d+/#i', $candidate)) {
			$upstream = $candidate;
		}
	}
}

$ch = curl_init($upstream);
if ($ch === false) {
	http_response_code(502);
	header("Content-Type: application/json; charset=utf-8");
	echo json_encode(["ok" => false, "error" => "Failed to initialize upstream MCP proxy."]);
	exit;
}

$forwardHeaders = [
	"Authorization: " . trim($authHeader),
	"Accept: " . ($_SERVER["HTTP_ACCEPT"] ?? "application/json, text/event-stream"),
];
if (!empty($_SERVER["CONTENT_TYPE"])) {
	$forwardHeaders[] = "Content-Type: " . $_SERVER["CONTENT_TYPE"];
}
if (!empty($_SERVER["HTTP_MCP_PROTOCOL_VERSION"])) {
	$forwardHeaders[] = "MCP-Protocol-Version: " . $_SERVER["HTTP_MCP_PROTOCOL_VERSION"];
}
if (!empty($_SERVER["HTTP_MCP_SESSION_ID"])) {
	$forwardHeaders[] = "Mcp-Session-Id: " . $_SERVER["HTTP_MCP_SESSION_ID"];
}
if (!empty($_SERVER["HTTP_LAST_EVENT_ID"])) {
	$forwardHeaders[] = "Last-Event-ID: " . $_SERVER["HTTP_LAST_EVENT_ID"];
}

$respHeaders = [];
curl_setopt_array($ch, [
	CURLOPT_CUSTOMREQUEST => $method,
	CURLOPT_HTTPHEADER => $forwardHeaders,
	CURLOPT_RETURNTRANSFER => true,
	CURLOPT_CONNECTTIMEOUT => 5,
	CURLOPT_TIMEOUT => 120,
	CURLOPT_FOLLOWLOCATION => false,
	CURLOPT_HEADERFUNCTION => static function ($curl, string $headerLine) use (&$respHeaders): int {
		$len = strlen($headerLine);
		$parts = explode(":", $headerLine, 2);
		if (count($parts) === 2) {
			$name = strtolower(trim($parts[0]));
			$value = trim($parts[1]);
			if (in_array($name, ["content-type", "www-authenticate", "mcp-session-id"], true)) {
				$respHeaders[$name] = $value;
			}
		}
		return $len;
	},
]);

if ($method === "POST") {
	curl_setopt($ch, CURLOPT_POSTFIELDS, $rawBody);
}

$respBody = curl_exec($ch);
if ($respBody === false) {
	$err = curl_error($ch);
	curl_close($ch);
	http_response_code(502);
	header("Content-Type: application/json; charset=utf-8");
	header("Cache-Control: no-store");
	echo json_encode([
		"jsonrpc" => "2.0",
		"error" => ["code" => -32002, "message" => "Upstream MCP server unavailable: " . $err],
		"id" => null,
	]);
	exit;
}

$statusCode = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
curl_close($ch);

http_response_code($statusCode > 0 ? $statusCode : 502);
header("Cache-Control: no-store");
header("X-Content-Type-Options: nosniff");
foreach ($respHeaders as $k => $v) {
	header($k . ": " . $v);
}
echo $respBody;
