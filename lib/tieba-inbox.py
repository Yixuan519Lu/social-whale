"""Read notifications for the bound account. Input and output are JSON over pipes."""
import asyncio
import json
import sys
import time


async def inbox(payload):
    import aiotieba

    events = {}
    async with aiotieba.Client(payload["session"]) as client:
        me = await client.get_self_info()
        if not me.user_id:
            raise ValueError("identity unavailable")
        for notifications in (await client.get_replys(), await client.get_ats()):
            if notifications.err:
                raise ValueError("inbox unavailable")
            for row in notifications:
                at = int(row.create_time) * 1000
                if at < payload["since"] or at > time.time() * 1000 + 60000:
                    continue
                if not row.author_id or row.author_id == me.user_id or not row.text.strip():
                    continue
                kind = row.content_type.name
                tid = getattr(row, "tid", 0) or row.thread.tid
                if kind not in ("THREAD", "POST", "COMMENT") or not tid or not row.fname:
                    continue
                if kind != "THREAD" and not row.pid:
                    continue
                event_id = f"{me.user_id}/{tid}/{row.pid or tid}"
                if event_id in events or len(events) >= 8:
                    continue
                root = row.pid
                if kind == "COMMENT":
                    floor = await client.get_comments(tid, row.pid, is_comment=True)
                    if floor.err or not floor.post.pid or not any(c.pid == row.pid for c in floor):
                        continue
                    root = floor.post.pid
                fid = getattr(row, "fid", 0) or await client.get_fid(row.fname)
                if not fid:
                    continue
                events[event_id] = dict(channel="tieba", id=event_id, scope=f"{me.user_id}/{tid}/{row.author_id}",
                    text=row.text[:1200], at=at, kind=kind, tid=str(tid), fid=str(fid), kw=row.fname,
                    root=str(root), pid=str(row.pid), uid=str(row.author_id),
                    nickname=row.user.nick_name_new or row.user.user_name, portrait=row.user.portrait)
    return sorted(events.values(), key=lambda item: item["at"])


if __name__ == "__main__":
    try:
        payload = json.load(sys.stdin)
        print(json.dumps(asyncio.run(asyncio.wait_for(inbox(payload), timeout=45))))
    except Exception:
        sys.exit(1)
