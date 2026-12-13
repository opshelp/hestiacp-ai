<?php
// HestiaCP AI — Session-authenticated API for personal scoped hestiacp-mcp Bearer tokens
// and non-sensitive panel UI configuration (brandName, chatEnabled, docsUrl).

declare(strict_types=1);

$TAB = "MCP";
include $_SERVER["DOCUMENT_ROOT"] . "/inc/main.php";

header("Content-Type: application/json; charset=utf-8");
header("Cache-Control: no-store");
header("X-Content-Type-Options: nosniff");

$loggedInUser = (string) ($_SESSION["user"] ?? "");
if ($loggedInUser === "" || !preg_match('/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,31}$/', $loggedInUser)) {
	http_response_code(401);
	echo json_encode(["ok" => false, "error" => "Not authenticated."]);
	exit;
}

// Non-admins can ONLY act on their own account. HestiaCP administrators get admin
// role when acting as themselves; when impersonating ($_SESSION["look"]), scope
// strictly to that user with the non-admin user role.
$isAdminSession = (($_SESSION["userContext"] ?? "") === "admin");
$lookUser = (string) ($_SESSION["look"] ?? "");
$isImpersonating = ($isAdminSession && $lookUser !== "" && preg_match('/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,31}$/', $lookUser) === 1);
$effectiveUser = $isImpersonating ? $lookUser : $loggedInUser;
$effectiveRole = ($isAdminSession && !$isImpersonating) ? "admin" : "user";

$panelCfg = [
	"brandName" => "HestiaCP AI",
	"chatEnabled" => true,
	"docsUrl" => "https://github.com/opshelp/hestiacp-mcp#readme",
];
$panelCfgPath = "/etc/hestia-ai/panel.json";
if (is_readable($panelCfgPath)) {
	$decodedCfg = json_decode((string) file_get_contents($panelCfgPath), true);
	if (is_array($decodedCfg)) {
		if (!empty($decodedCfg["brandName"]) && is_string($decodedCfg["brandName"])) {
			$panelCfg["brandName"] = substr(trim($decodedCfg["brandName"]), 0, 60);
		}
		if (isset($decodedCfg["chatEnabled"])) {
			$panelCfg["chatEnabled"] = (bool) $decodedCfg["chatEnabled"];
		}
		if (!empty($decodedCfg["docsUrl"]) && is_string($decodedCfg["docsUrl"])) {
			$panelCfg["docsUrl"] = trim($decodedCfg["docsUrl"]);
		}
	}
}

$scheme = (!empty($_SERVER["HTTPS"]) && $_SERVER["HTTPS"] !== "off") ? "https" : "http";
$host = (string) ($_SERVER["HTTP_HOST"] ?? gethostname());
$mcpUrl = $scheme . "://" . $host . "/mcp/";

function run_token_helper(array $args): array {
	$escaped = array_map("escapeshellarg", $args);
	$cmd = HESTIA_CMD . "v-hestia-ai-token " . implode(" ", $escaped) . " 2>&1";
	$output = [];
	$rc = 0;
	exec($cmd, $output, $rc);
	$raw = trim(implode("\n", $output));
	$decoded = json_decode($raw, true);
	if (!is_array($decoded)) {
		return ["ok" => false, "error" => $raw !== "" ? $raw : "Helper exited with code " . $rc, "_rc" => $rc];
	}
	$decoded["_rc"] = $rc;
	return $decoded;
}

$method = $_SERVER["REQUEST_METHOD"] ?? "GET";

if ($method === "GET") {
	$res = run_token_helper(["list", $effectiveUser]);
	$rc = (int) ($res["_rc"] ?? 1);
	unset($res["_rc"]);
	if ($rc !== 0 || empty($res["ok"])) {
		http_response_code(400);
		echo json_encode(["ok" => false, "error" => $res["error"] ?? "Failed to list tokens."]);
		exit;
	}
	echo json_encode([
		"ok" => true,
		"user" => $effectiveUser,
		"role" => $effectiveRole,
		"allowedModes" => $effectiveRole === "admin" ? ["readonly", "write", "full"] : ["readonly", "write"],
		"mcpUrl" => $mcpUrl,
		"brandName" => $panelCfg["brandName"],
		"chatEnabled" => $panelCfg["chatEnabled"],
		"docsUrl" => $panelCfg["docsUrl"],
		"tokens" => $res["tokens"] ?? [],
	]);
	exit;
}

if ($method === "POST") {
	if (!verify_csrf($_POST, true)) {
		http_response_code(401);
		echo json_encode(["ok" => false, "error" => "Invalid CSRF token. Reload the page and retry."]);
		exit;
	}

	$action = (string) ($_POST["action"] ?? "");
	if ($action === "create") {
		$mode = strtolower(trim((string) ($_POST["mode"] ?? "readonly")));
		$allowedModes = $effectiveRole === "admin" ? ["readonly", "write", "full"] : ["readonly", "write"];
		if (!in_array($mode, $allowedModes, true)) {
			http_response_code(400);
			echo json_encode(["ok" => false, "error" => "Mode not allowed for this account."]);
			exit;
		}
		$label = trim((string) ($_POST["label"] ?? ""));
		$label = preg_replace('/[\x00-\x1f\x7f]+/', " ", $label);
		$label = substr((string) $label, 0, 80);

		$args = ["create", $effectiveUser, $effectiveRole, $mode];
		if ($label !== "") {
			$args[] = $label;
		}
		$res = run_token_helper($args);
		$rc = (int) ($res["_rc"] ?? 1);
		unset($res["_rc"]);
		if ($rc !== 0 || empty($res["ok"])) {
			http_response_code(400);
			echo json_encode(["ok" => false, "error" => $res["error"] ?? "Failed to create token."]);
			exit;
		}
		$res["mcpUrl"] = $mcpUrl;
		echo json_encode($res);
		exit;
	}

	if ($action === "revoke") {
		$tokenId = trim((string) ($_POST["token_id"] ?? ""));
		if (!preg_match('/^[a-f0-9]{12}$/', $tokenId)) {
			http_response_code(400);
			echo json_encode(["ok" => false, "error" => "Invalid token ID."]);
			exit;
		}
		$res = run_token_helper(["revoke", $effectiveUser, $tokenId]);
		$rc = (int) ($res["_rc"] ?? 1);
		unset($res["_rc"]);
		if ($rc !== 0 || empty($res["ok"])) {
			http_response_code(400);
			echo json_encode(["ok" => false, "error" => $res["error"] ?? "Failed to revoke token."]);
			exit;
		}
		echo json_encode($res);
		exit;
	}

	http_response_code(400);
	echo json_encode(["ok" => false, "error" => "Unsupported action."]);
	exit;
}

http_response_code(405);
echo json_encode(["ok" => false, "error" => "Method not allowed."]);
