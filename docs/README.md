# ХАК ИТ · материалы Кубка ИРИП

[Проверить проект без Telegram](https://irip.bloomee.ru/demo/) · [Пять шагов и инструкция запуска](../README.md) · [Исходная версия до Кубка](https://github.com/B1oomEe/hack-it-irip/tree/a21d0c0c8eed38f181aa09054cb80e9ead1dd044)

Для проверки трёх пользовательских историй начните с **№5**. Архитектура и схема данных — в **№4**. В №6 разобран автоматический тест, а в №8 приведены данные каталога и две цели для проверки с командами.

| № | Документ | Что в нём | Исходник |
|---|---|---|---|
| 1 | [Паспорт продукта](competition/01-product-passport.pdf) | От поиска хакатона и регистрации до проверки работ | [Текст](product/01-product-passport.md) |
| 2 | [Аналоги](competition/02-analogues.pdf) | Сравнение семи инструментов и отличие от списка задач | [Текст](product/02-analogues.md) |
| 3 | [Границы продукта](competition/03-scope.pdf) | Почему файлы остаются у авторов, а отправляет капитан | [Текст](product/03-scope.md) |
| 4 | [Архитектура и данные](competition/04-architecture.pdf) | Участники, сервисы, хранение и доступ | [Схемы и текст](product/04-architecture.md) |
| 5 | [Объём MVP](competition/05-mvp.pdf) | Права капитана и участника, три истории и критерии приёмки | [Текст](product/05-mvp.md) |
| 6 | [Ценность для университета](competition/06-university-value.pdf) | Польза для преподавателя и проверка пяти обязательных ссылок | [Текст](product/06-university-value.md) |
| 7 | [Внедрение](competition/07-implementation.pdf) | Условия подключения каталога к университетской системе | [Текст](product/07-implementation.md) |
| 8 | [Метрики](competition/08-metrics.pdf) | Сроки в каталоге, полнота первой сдачи и время проверки | [Текст](product/08-metrics.md) |

## Где искать реализацию

- **Материалы к сдаче:** [правила и права участников](../src/hackit/domain/submissions.py), [API](../src/hackit/api/routes/submissions.py), [экран Mini App](../frontend/src/components/SubmissionSheet.tsx), [тесты](../tests/domain/test_submissions.py).
- **Демо:** [подготовка учебной команды](../src/hackit/domain/demo_team.py), [изоляция данных и браузерный тест](development/browser-demo.md).
- **Макет СДО:** [подключение и примеры запросов](integration/README.md), [контракт OpenAPI](../contracts/sdo-openapi.yaml), [отбор опубликованных анонсов](../src/hackit/domain/sdo_catalog.py).
- **Данные и измерения:** [снимок каталога](evidence/catalog-2026-12-17.json), [результаты на учебных данных](evidence/baseline.md) и [методика измерений с командами](evidence/pilot.md).

Карточка №9 с точной версией, презентация, декларация, состав команды и доступ для проверки стенда передаются организаторам через СДО.
