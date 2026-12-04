"""Клавиатуры бота."""

from aiogram.types import InlineKeyboardButton, InlineKeyboardMarkup, WebAppInfo

from hackit.notify.messages import Msg


def msg_markup(msg: Msg) -> InlineKeyboardMarkup | None:
    if not msg.buttons:
        return None
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [
                InlineKeyboardButton(
                    text=b.text,
                    callback_data=b.callback_data,
                    url=b.url,
                    web_app=WebAppInfo(url=b.web_app_url) if b.web_app_url else None,
                )
                for b in row
            ]
            for row in msg.buttons
        ]
    )


def rows(*rows_: list[tuple[str, str]]) -> InlineKeyboardMarkup:
    """Кнопки (текст, callback_data) по рядам."""
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [InlineKeyboardButton(text=t, callback_data=d) for t, d in row] for row in rows_
        ]
    )


def miniapp(url: str, text: str = "Открыть hack-it") -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[[InlineKeyboardButton(text=text, web_app=WebAppInfo(url=url))]]
    )
