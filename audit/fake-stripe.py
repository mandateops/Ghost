#!/usr/bin/env python3
import json
from http.server import BaseHTTPRequestHandler, HTTPServer


SUBSCRIPTION = {
    "id": "sub_ghost_audit_001",
    "object": "subscription",
    "status": "active",
    "customer": "cus_ghost_audit_001",
    "currency": "usd",
    "current_period_end": 1900000000,
    "cancel_at_period_end": False,
    "canceled_at": None,
    "start_date": 1700000000,
    "default_payment_method": None,
    "plan": {
        "id": "price_ghost_audit_001",
        "object": "plan",
        "active": True,
        "amount": 1000,
        "currency": "usd",
        "interval": "month",
        "nickname": "Monthly",
        "product": "prod_ghost_audit_001",
    },
    "items": {
        "object": "list",
        "data": [
            {
                "id": "si_ghost_audit_001",
                "object": "subscription_item",
                "price": {
                    "id": "price_ghost_audit_001",
                    "object": "price",
                    "type": "recurring",
                    "active": True,
                    "currency": "usd",
                    "unit_amount": 1000,
                    "recurring": {"interval": "month"},
                    "product": "prod_ghost_audit_001",
                },
            }
        ],
    },
}

CUSTOMER = {
    "id": "cus_ghost_audit_001",
    "object": "customer",
    "email": "member@example.com",
    "name": "Audit Member",
    "subscriptions": {"object": "list", "data": [SUBSCRIPTION]},
}


PRICE_SEQ = 0


class Handler(BaseHTTPRequestHandler):
    def _send(self, payload, status=200):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            return self._send({"ok": True})
        if self.path.startswith("/v1/subscriptions/"):
            return self._send(SUBSCRIPTION)
        if self.path.startswith("/v1/customers/"):
            return self._send(CUSTOMER)
        if self.path.startswith("/v1/products/"):
            return self._send({"id": "prod_ghost_audit_001", "object": "product", "name": "Audit Tier", "active": True})
        if self.path.startswith("/v1/prices/"):
            return self._send(SUBSCRIPTION["items"]["data"][0]["price"])
        if self.path.startswith("/v1/customers"):
            return self._send({"object": "list", "data": [CUSTOMER]})
        return self._send({"object": "list", "data": []})

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length:
            self.rfile.read(length)
        if self.path.startswith("/v1/customers"):
            return self._send(CUSTOMER)
        if self.path.startswith("/v1/products"):
            return self._send({"id": "prod_ghost_audit_001", "object": "product", "name": "Audit Tier", "active": True})
        if self.path.startswith("/v1/prices"):
            global PRICE_SEQ
            PRICE_SEQ += 1
            price = dict(SUBSCRIPTION["items"]["data"][0]["price"])
            price["id"] = f"price_ghost_audit_{PRICE_SEQ:03d}"
            return self._send(price)
        if self.path.startswith("/v1/webhook_endpoints"):
            return self._send({"id": "we_ghost_audit_001", "object": "webhook_endpoint", "secret": "whsec_ghost_audit_synthetic_001"})
        return self._send({"ok": True})

    def log_message(self, format, *args):
        return


if __name__ == "__main__":
    HTTPServer(("0.0.0.0", 12111), Handler).serve_forever()
