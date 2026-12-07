"""Платёжные провайдеры. Банк ещё не выбран — интерфейс общий, конкретный
эквайринг (Т-Банк, Сбер, Альфа, ЮKassa…) добавляется отдельным классом:

  create(num, amount, email, phone, items, return_url) → {"id", "url"}
      регистрирует платёж у банка вместе с чеком 54-ФЗ (items), отдаёт ссылку
      на платёжную форму;
  webhook(request) → {"num", "paid", "pay_id"} | None
      проверяет подпись уведомления банка; деньги считаем полученными только
      по webhook, а не по возврату покупателя на сайт;
  webhook_ok() → ответ, который банк ждёт в подтверждение.
"""
import os

from fastapi.responses import PlainTextResponse


class TestPay:
    """Заглушка: оплата кнопкой на нашей же странице. Только для разработки."""
    name = "test"

    async def create(self, num, amount, email, phone, items, return_url):
        k = return_url.split("k=", 1)[1]
        return {"id": "test-" + num, "url": f"/pay/test/{num}?k={k}"}

    async def webhook(self, req):
        return None

    def webhook_ok(self):
        return PlainTextResponse("OK")


_PROVIDERS = {"test": TestPay}
_inst = None


def provider():
    global _inst
    if _inst is None:
        name = (os.getenv("PAY_PROVIDER") or "test").strip()
        if name not in _PROVIDERS:
            raise RuntimeError(f"PAY_PROVIDER={name} не поддерживается")
        _inst = _PROVIDERS[name]()
    return _inst
