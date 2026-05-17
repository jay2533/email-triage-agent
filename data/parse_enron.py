import urllib.request
import tarfile
import os
import csv
import email
from email import policy
from pathlib import Path

OUTPUT_CSV = Path(__file__).parent / "sample_emails.csv"
DOWNLOAD_URL = "https://www.cs.cmu.edu/~enron/enron_mail_20150507.tar.gz"
TARFILE = Path(__file__).parent / "enron.tar.gz"
EXTRACT_DIR = Path(__file__).parent / "maildir"
TARGET_COUNT = 10

# Employees whose mailboxes we extract from the Enron archive. Chosen because
# their inboxes contain a varied mix of meeting requests, urgent issues, and
# actionable to-dos — exactly the surface area that exercises every triage
# tool the agent can call. Anything outside this set is skipped during
# extraction so we don't unpack the full 400 MB corpus.
TARGET_EMPLOYEES = frozenset({
    "mann-k",
    "kitchen-l",
    "sanders-r",
    "taylor-m",
    "white-s",
})
# Alphabetically-last target — used as an early-break sentinel below. The
# Enron archive is sorted by employee, so once tar iteration moves past
# this entry there's nothing useful left.
LAST_TARGET_EMPLOYEE = max(TARGET_EMPLOYEES)

def download():
    if TARFILE.exists():
        print("Archive already downloaded, skipping.")
        return
    print("Downloading Enron dataset (~400MB)...")
    urllib.request.urlretrieve(DOWNLOAD_URL, TARFILE, reporthook=progress)
    print()

def progress(count, block, total):
    pct = min(count * block / total * 100, 100)
    print(f"\r  {pct:.1f}%", end="", flush=True)

def extract():
    """Extract only the TARGET_EMPLOYEES mailboxes from the Enron archive.

    Skips any tar member whose path doesn't start with
    ``maildir/<one of TARGET_EMPLOYEES>/``. Files for the listed employees
    are written to EXTRACT_DIR. Re-running is a no-op if EXTRACT_DIR already
    exists.
    """
    if EXTRACT_DIR.exists():
        print("Already extracted, skipping.")
        return
    print(
        "Extracting target employees: "
        + ", ".join(sorted(TARGET_EMPLOYEES))
    )
    EXTRACT_DIR.mkdir(exist_ok=True)
    seen_employees = set()

    with tarfile.open(TARFILE, "r:gz") as tar:
        for member in tar:
            parts = Path(member.name).parts
            # Tar layout: maildir/<employee>/<folder>/<file>. Skip the root
            # "maildir/" entry and any malformed paths.
            if len(parts) < 2:
                continue
            employee = parts[1]

            # Allowlist filter — only extract members under a target employee.
            if employee not in TARGET_EMPLOYEES:
                # Early break: the archive is sorted alphabetically by
                # employee, so once iteration crosses the last target there
                # is nothing useful left to read. This avoids streaming
                # through ~350 MB of irrelevant employees after we're done.
                if employee > LAST_TARGET_EMPLOYEE:
                    break
                continue

            if employee not in seen_employees:
                seen_employees.add(employee)
                print(f"  Extracting: {employee}")

            try:
                tar.extract(member, Path(__file__).parent, filter='data')
            except Exception:
                # Swallow individual file failures (e.g. symlinks blocked by
                # the data filter, or odd Windows path quirks) so one bad
                # file doesn't abort the rest of the extraction.
                continue

    print(f"Done extracting {len(seen_employees)} employees.")

def parse_emails():
    rows = []
    email_id = 1
    employees = sorted(EXTRACT_DIR.iterdir())

    for emp in employees:
        if not emp.is_dir():
            continue
        for fpath in emp.rglob("*"):
            if not fpath.is_file():
                continue
            try:
                raw = fpath.read_bytes()
                msg = email.message_from_bytes(raw, policy=policy.default)
                subject = str(msg.get("subject", "")).strip()
                sender  = str(msg.get("from", "")).strip()
                to      = str(msg.get("to", "")).strip()
                cc      = str(msg.get("cc", "")).strip()
                date    = str(msg.get("date", "")).strip()
                body    = ""
                if msg.is_multipart():
                    for part in msg.walk():
                        if part.get_content_type() == "text/plain":
                            body = part.get_content()
                            break
                else:
                    body = msg.get_content()
                body = body.strip()
                if len(body) < 80 or not subject or not sender:
                    continue
                low = body.lower()
                if any(x in low for x in ["automatically", "unsubscribe", "do not reply"]):
                    continue
                rows.append({
                    "id": f"enron_{email_id:05d}",
                    "from": sender,
                    "to": to,
                    "cc": cc,
                    "subject": subject,
                    "date": date,
                    "body": body[:4000]
                })
                email_id += 1
                if len(rows) >= TARGET_COUNT:
                    return rows
            except Exception:
                continue
    return rows

def write_csv(rows):
    fields = ["id", "from", "to", "cc", "subject", "date", "body"]
    with open(OUTPUT_CSV, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)
    print(f"Wrote {len(rows)} emails to {OUTPUT_CSV}")

if __name__ == "__main__":
    download()
    extract()
    print("Parsing emails...")
    rows = parse_emails()
    if len(rows) < TARGET_COUNT:
        print(f"Warning: only found {len(rows)} emails. Still writing CSV.")
    write_csv(rows)
    print("Done! Sample CSV is ready.")