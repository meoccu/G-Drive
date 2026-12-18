import { Hono } from "hono";
import { actorOf, authenticate, requireScope, type AppEnv, type Principal } from "../auth";
import { HttpError, chroot, clientIp, encodePath, isWithin, normalizePath, unchroot } from "../lib/util";
import { FsOps } from "../ops";
import { audit } from "../sync";
import type { Entry } from "../vfs";

const DAV_METHODS = "OPTIONS, GET, HEAD, PUT, DELETE, MKCOL, MOVE, COPY, PROPFIND, PROPPATCH, LOCK, UNLOCK";

function xmlEscape(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

function propXml(href: string, e: Entry): string {
	const mod = e.modified ? `<D:getlastmodified>${new Date(e.modified).toUTCString()}</D:getlastmodified>` : "";
	const resType = e.isDir ? "<D:resourcetype><D:collection/></D:resourcetype>" : "<D:resourcetype/>";
	const len = e.isDir ? "" : `<D:getcontentlength>${e.size}</D:getcontentlength>`;
	const type = e.isDir ? "" : `<D:getcontenttype>${xmlEscape(e.mimeType)}</D:getcontenttype>`;
	const etag = e.id ? `<D:getetag>"${xmlEscape(e.id)}-${xmlEscape(e.modified ?? "")}"</D:getetag>` : "";
	return `<D:response><D:href>${xmlEscape(href)}</D:href><D:propstat><D:prop><D:displayname>${xmlEscape(e.name)}</D:displayname>${resType}${len}${type}${mod}${etag}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
}

function davPath(reqPath: string): string {
	const stripped = reqPath.replace(/^\/dav\/?/, "/");
	try {
		return normalizePath(decodeURIComponent(stripped));
	} catch {
		return normalizePath(stripped);
	}
}

function destinationPath(destHeader: string | null, root: string): string {
	if (!destHeader) throw new HttpError(400, "缺少 Destination 请求头");
	let pathname: string;
	try {
		pathname = new URL(destHeader).pathname;
	} catch {
		pathname = destHeader;
	}
	if (!pathname.startsWith("/dav")) throw new HttpError(403, "目标路径不在 WebDAV 服务范围内");
	const full = chroot(root, davPath(pathname));
	if (!isWithin(root, full)) throw new HttpError(403, "目标路径超出沙箱目录");
	return full;
}

function unauthorized(): Response {
	return new Response("Unauthorized", {
		status: 401,
		headers: { "WWW-Authenticate": 'Basic realm="GDrive NAS WebDAV", charset="UTF-8"' },
	});
}

/** 标准 WebDAV 协议栈（挂载在 /dav） */
export const webdavRoutes = new Hono<AppEnv>();

webdavRoutes.all("*", async (c) => {
	const method = c.req.method.toUpperCase();
	if (method === "OPTIONS") {
		return new Response(null, {
			status: 204,
			headers: { Allow: DAV_METHODS, DAV: "1, 2", "MS-Author-Via": "DAV" },
		});
	}

	let p: Principal;
	try {
		p = await authenticate(c.req.raw, c.env, c.executionCtx, "webdav");
	} catch (e) {
		if (e instanceof HttpError && e.status === 401) return unauthorized();
		throw e;
	}

	const relPath = davPath(new URL(c.req.url).pathname);
	const fullPath = chroot(p.root, relPath);
	const ops = new FsOps(c.env);
	const ip = clientIp(c.req.raw);
	const log = (action: string, target: string, detail?: unknown) =>
		audit(c.env, c.executionCtx, actorOf(p), `dav_${action}`, target, ip, detail);

	switch (method) {
		case "PROPFIND": {
			requireScope(p, "read");
			const depth = c.req.header("Depth") ?? "1";
			const self = await ops.stat(fullPath);
			const entries: Entry[] = [self];
			if (self.isDir && depth !== "0") {
				const children = await ops.list(fullPath, false, c.executionCtx);
				entries.push(...children);
			}
			const body =
				`<?xml version="1.0" encoding="utf-8"?>` +
				`<D:multistatus xmlns:D="DAV:">` +
				entries
					.map((e) => {
						const r = unchroot(p.root, e.path);
						const href = `/dav${r === "/" ? "/" : encodePath(r) + (e.isDir ? "/" : "")}`;
						return propXml(href, e);
					})
					.join("") +
				`</D:multistatus>`;
			return new Response(body, {
				status: 207,
				headers: { "Content-Type": "application/xml; charset=utf-8", DAV: "1, 2" },
			});
		}

		case "GET":
		case "HEAD": {
			requireScope(p, "read");
			return ops.download(fullPath, c.req.raw, { head: method === "HEAD", inline: true });
		}

		case "PUT": {
			requireScope(p, "write");
			const lenH = c.req.header("X-Expected-Entity-Length") ?? c.req.header("Content-Length");
			const length = lenH !== undefined && lenH !== "" && !Number.isNaN(Number(lenH)) ? Number(lenH) : null;
			const res = await ops.uploadStream(fullPath, c.req.raw.body, length, c.req.header("Content-Type") ?? null, true);
			log("upload", fullPath, { size: res.entry.size });
			return new Response(null, { status: res.created ? 201 : 204 });
		}

		case "MKCOL": {
			requireScope(p, "write");
			const res = await ops.mkdir(fullPath, false);
			if (!res.created) throw new HttpError(405, "目录已存在");
			log("mkdir", fullPath);
			return new Response(null, { status: 201 });
		}

		case "DELETE": {
			requireScope(p, "delete");
			await ops.remove(fullPath);
			log("delete", fullPath);
			return new Response(null, { status: 204 });
		}

		case "MOVE": {
			requireScope(p, "write");
			const dest = destinationPath(c.req.header("Destination") ?? null, p.root);
			const overwrite = (c.req.header("Overwrite") ?? "T").toUpperCase() !== "F";
			const res = await ops.move(fullPath, dest, overwrite);
			log("move", fullPath, { to: dest });
			return new Response(null, { status: res.created ? 201 : 204 });
		}

		case "COPY": {
			requireScope(p, "write");
			const dest = destinationPath(c.req.header("Destination") ?? null, p.root);
			const overwrite = (c.req.header("Overwrite") ?? "T").toUpperCase() !== "F";
			const res = await ops.copy(fullPath, dest, overwrite);
			log("copy", fullPath, { to: dest });
			return new Response(null, { status: res.created ? 201 : 204 });
		}

		// 部分客户端（macOS Finder / Windows WebClient）写入前会发 LOCK / UNLOCK / PROPPATCH
		case "LOCK": {
			requireScope(p, "write");
			const token = `urn:uuid:${crypto.randomUUID()}`;
			const xml = `<?xml version="1.0" encoding="utf-8"?><D:prop xmlns:D="DAV:"><D:lockdiscovery><D:activelock><D:locktype><D:write/></D:locktype><D:lockscope><D:exclusive/></D:lockscope><D:depth>0</D:depth><D:timeout>Second-600</D:timeout><D:locktoken><D:href>${token}</D:href></D:locktoken></D:activelock></D:lockdiscovery></D:prop>`;
			return new Response(xml, {
				status: 200,
				headers: { "Content-Type": "application/xml; charset=utf-8", "Lock-Token": `<${token}>` },
			});
		}

		case "UNLOCK":
			return new Response(null, { status: 204 });

		case "PROPPATCH":
			return new Response(
				`<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>${xmlEscape(new URL(c.req.url).pathname)}</D:href><D:propstat><D:prop/><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`,
				{ status: 207, headers: { "Content-Type": "application/xml; charset=utf-8" } },
			);

		default:
			return new Response("Method Not Allowed", { status: 405, headers: { Allow: DAV_METHODS } });
	}
});
