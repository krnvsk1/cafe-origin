using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Cafe.API.Authorization;
using Cafe.API.Data;
using Cafe.API.Extensions;
using Cafe.API.Models;
using Cafe.API.Services;
using Cafe.API.Services.Fiscal;
using Cafe.API.Services.Printing;

namespace Cafe.API.Controllers
{
    /// <summary>
    /// Касса: заказы у стойки (в зале и с собой). Оплата принимается сразу, заказ уходит на кухню,
    /// продукты списываются по техкартам.
    /// </summary>
    [ApiController]
    [Route("api/pos")]
    [HasPermission(Permissions.Pos)]
    [RequireServiceMode(ServiceModeFeature.Pos)]
    public class PosController : ControllerBase
    {
        public const string Source = "pos";
        private static readonly string[] OrderTypes = { "В зале", "Самовывоз" };

        private readonly ApplicationDbContext _context;
        private readonly IOrderStatusService _statusService;
        private readonly IOrderEventBus _events;
        private readonly FiscalService _fiscal;
        private readonly ILogger<PosController> _logger;
        private readonly PrintService _print;
        private readonly BrandSettingsProvider _brand;
        private readonly IInventoryService _inventory;

        public PosController(ApplicationDbContext context, IOrderStatusService statusService, IOrderEventBus events, FiscalService fiscal, ILogger<PosController> logger, PrintService print, BrandSettingsProvider brand, IInventoryService inventory)
        {
            _context = context;
            _statusService = statusService;
            _events = events;
            _fiscal = fiscal;
            _logger = logger;
            _print = print;
            _brand = brand;
            _inventory = inventory;
        }

        public class PosAddonRequest
        {
            public int AddonId { get; set; }
            public int Quantity { get; set; } = 1;
        }

        public class PosItemRequest
        {
            public int DishId { get; set; }
            public int Quantity { get; set; } = 1;
            /// <summary>Вес весового блюда, г</summary>
            public int? Weight { get; set; }
            public List<PosAddonRequest> Addons { get; set; } = new();
            public string? Comment { get; set; }
        }

        public class PosOrderRequest
        {
            public List<PosItemRequest> Items { get; set; } = new();
            /// <summary>«В зале» или «Самовывоз» (с собой)</summary>
            public string OrderType { get; set; } = "В зале";
            /// <summary>cash или card</summary>
            public string PaymentMethod { get; set; } = "cash";
            /// <summary>Сколько дал гость наличными — для расчёта сдачи</summary>
            public decimal? CashReceived { get; set; }
            public string? CustomerName { get; set; }
            /// <summary>Телефон гостя: если он зарегистрирован, заказ попадёт в его историю и принесёт баллы</summary>
            public string? Phone { get; set; }
            public string? Comment { get; set; }
            /// <summary>Сразу отправить на кухню (статус «Готовится»)</summary>
            public bool SendToKitchen { get; set; } = true;
            /// <summary>Скидка (право «Скидки»): percent или amount</summary>
            public string? DiscountType { get; set; }
            public decimal? DiscountValue { get; set; }
        }

        // POST: api/pos/orders — принять заказ на кассе
        [HttpPost("orders")]
        public async Task<IActionResult> Create([FromBody] PosOrderRequest request)
        {
            if (request.Items.Count == 0) return BadRequest(new { message = "Добавьте позиции в чек" });
            if (request.Items.Count > 100) return BadRequest(new { message = "Слишком много позиций в одном чеке" });
            if (request.Items.Any(i => i.Quantity <= 0 || i.Quantity > 99 || i.Addons.Any(a => a.Quantity <= 0 || a.Quantity > 20)))
                return BadRequest(new { message = "Проверьте количество" });
            if (!OrderTypes.Contains(request.OrderType)) return BadRequest(new { message = "Выберите: в зале или с собой" });

            var payment = request.PaymentMethod?.Trim().ToLowerInvariant();
            if (payment is not ("cash" or "card")) return BadRequest(new { message = "Выберите способ оплаты" });

            var modes = await ServiceModesProvider.GetAsync(_context);

            var (built, total, buildError) = await BuildItemsAsync(_context, request.Items, request.OrderType);
            if (buildError != null) return BadRequest(new { message = buildError });

            var cashierId = User.GetUserId();
            var customerUserId = await FindCustomerAsync(request.Phone);

            await using var tx = await _context.Database.BeginTransactionAsync();

            var order = new Order
            {
                UserId = customerUserId,
                CustomerName = string.IsNullOrWhiteSpace(request.CustomerName) ? "Гость" : request.CustomerName.Trim(),
                Phone = request.Phone?.Trim() ?? string.Empty,
                Address = request.OrderType == "В зале" ? "В зале" : "Самовывоз",
                DeliveryType = request.OrderType,
                Notes = string.IsNullOrWhiteSpace(request.Comment) ? null : request.Comment.Trim(),
                Status = OrderStatuses.New,
                PaymentMethod = payment,
                PaymentStatus = "unpaid",
                Source = Source,
                CashierId = cashierId,
                CreatedAt = DateTime.UtcNow,
                AccessToken = Convert.ToHexString(System.Security.Cryptography.RandomNumberGenerator.GetBytes(16)).ToLowerInvariant()
            };

            foreach (var orderItem in built!) order.OrderItems.Add(orderItem);

            // Скидка от кассира (право «Скидки») — распределится по позициям чека
            if (request.DiscountValue is > 0 && !string.IsNullOrEmpty(request.DiscountType))
            {
                if (!User.HasPermission(Permissions.Discounts)) return StatusCode(403, new { message = "Нет права добавлять скидки" });
                if (WaiterController.ValidateDiscount(new WaiterController.DiscountRequest { Type = request.DiscountType, Value = request.DiscountValue }) is { } derr)
                    return BadRequest(new { message = derr });
                var d = DiscountTypes.Of(request.DiscountType, request.DiscountValue, total);
                order.ManualDiscount = d;
                order.ManualDiscountBy = cashierId;
                order.DiscountAmount += d;
                total -= d;
            }
            order.Total = total;
            _context.Orders.Add(order);
            await _context.SaveChangesAsync();
            if (modes.KitchenEnabled && request.SendToKitchen)
                await _statusService.ChangeStatusAsync(order, OrderStatuses.Preparing);
            await tx.CommitAsync();

            _events.Publish(new OrderEvent("created", order.Id, order.UserId, order.Status, null, DateTime.UtcNow));
            _logger.LogInformation("🧾 Касса: предчек заказа #{OrderId} на {Total} ₽ ({Payment}), кассир {CashierId}", order.Id, order.Total, payment, cashierId);

            if (!modes.KitchenEnabled || !request.SendToKitchen)
            {
                try { await EnqueuePrecheckAsync(order.Id); }
                catch (Exception ex) { _logger.LogError(ex, "Не удалось автоматически напечатать предчек заказа #{OrderId}", order.Id); }
            }

            return Ok(new
            {
                order.Id,
                order.Total,
                order.Status,
                order.PaymentMethod,
                order.PaymentStatus,
                customerFound = customerUserId.HasValue
            });
        }

        public class PosPaymentRequest
        {
            public string PaymentMethod { get; set; } = "cash";
            public decimal? CashReceived { get; set; }
        }

        [HttpPost("orders/{id:int}/pay")]
        public async Task<IActionResult> Pay(int id, [FromBody] PosPaymentRequest request)
        {
            var payment = request.PaymentMethod?.Trim().ToLowerInvariant();
            if (payment is not ("cash" or "card")) return BadRequest(new { message = "Выберите способ оплаты" });
            await using var tx = await _context.Database.BeginTransactionAsync();
            await LockOrderAsync(id);
            var order = await _context.Orders.Include(o => o.OrderItems).FirstOrDefaultAsync(o => o.Id == id && o.Source == Source);
            if (order == null) return NotFound(new { message = "Заказ кассы не найден" });
            if (order.PaymentStatus != "unpaid" || order.Status == OrderStatuses.Cancelled)
                return Conflict(new { message = "Заказ уже оплачен или отменён" });
            if (order.Total <= 0 || order.OrderItems.Count == 0) return BadRequest(new { message = "В заказе нет позиций" });
            if (payment == "cash" && request.CashReceived.HasValue && request.CashReceived.Value < order.Total)
                return BadRequest(new { message = $"Получено меньше суммы чека ({order.Total:0.##} ₽)" });

            order.PaymentMethod = payment;
            order.PaymentStatus = "paid";
            order.PaidAt = DateTime.UtcNow;
            await _context.SaveChangesAsync();
            _events.Publish(new OrderEvent("paid", order.Id, order.UserId, order.Status, null, DateTime.UtcNow));
            await tx.CommitAsync();

            object? fiscal = null;
            if (order.Total > 0 && await _fiscal.EnabledAsync())
            {
                try { fiscal = FiscalController.View(await _fiscal.PrintAsync(order.Id, Models.FiscalKinds.Sell, User.GetUserId(), HttpContext.RequestAborted)); }
                catch (FiscalException ex) { fiscal = new { status = Models.FiscalStatuses.Error, error = ex.Message }; }
            }
            return Ok(new
            {
                order.Id, order.Total, order.Status, order.PaymentMethod, fiscal,
                change = payment == "cash" && request.CashReceived.HasValue ? request.CashReceived.Value - order.Total : (decimal?)null
            });
        }

        [HttpPost("orders/{id:int}/precheck")]
        public async Task<IActionResult> PrintPrecheck(int id)
        {
            var order = await _context.Orders.AsNoTracking().FirstOrDefaultAsync(x => x.Id == id && x.Source == Source);
            if (order == null) return NotFound(new { message = "Заказ кассы не найден" });
            try { return Ok(new { jobId = await EnqueuePrecheckAsync(id) }); }
            catch (InvalidOperationException ex) { return BadRequest(new { message = ex.Message }); }
        }

        private async Task<int> EnqueuePrecheckAsync(int orderId)
        {
            var settings = await _print.SettingsAsync();
            if (!settings.Enabled) throw new InvalidOperationException("Принтер счетов не настроен — включите его в «Настройке интеграций» → «Принтер счетов»");
            var order = await _context.Orders.Include(o => o.OrderItems).ThenInclude(i => i.SelectedAddons)
                .FirstAsync(o => o.Id == orderId && o.Source == Source);
            if (order.Status == OrderStatuses.Cancelled) throw new InvalidOperationException("Нельзя напечатать предчек отменённого заказа");
            var lines = order.OrderItems.Where(i => i.Quantity > 0).Select(i =>
            {
                var addons = i.SelectedAddons.Select(a => a.Quantity > 1 ? $"{a.AddonName} x{a.Quantity}" : a.AddonName).ToList();
                var name = addons.Count > 0 ? $"{i.Name} + {string.Join(", ", addons)}" : i.Name;
                var unit = i.Price + i.SelectedAddons.Sum(a => a.Price * a.Quantity);
                return new PrecheckLine(name, i.Quantity, unit, unit * i.Quantity);
            }).ToList();
            if (lines.Count == 0) throw new InvalidOperationException("В заказе нет блюд");
            var adjustment = order.DiscountAmount > 0
                ? new[] { new PrecheckAdjustment("Скидка", -order.DiscountAmount) }
                : null;
            var data = new PrecheckData((await _brand.GetAsync()).DisplayName, "", $"заказ №{order.Id}", null, null,
                order.CreatedAt, DateTime.UtcNow, lines, settings.Footer, Title: "Счёт для гостя", Adjustments: adjustment,
                Info: new[] { order.DeliveryType });
            var job = await _print.EnqueueAsync("precheck", order.Id, $"Предчек: заказ №{order.Id}", PrintService.Precheck(settings, data), User.GetUserId());
            return job.Id;
        }

        [HttpPut("orders/{id:int}")]
        public async Task<IActionResult> UpdateDraft(int id, [FromBody] PosOrderRequest request)
        {
            await using var tx = await _context.Database.BeginTransactionAsync();
            await LockOrderAsync(id);
            var order = await _context.Orders.Include(o => o.OrderItems).ThenInclude(i => i.SelectedAddons)
                .FirstOrDefaultAsync(o => o.Id == id && o.Source == Source);
            if (order == null) return NotFound(new { message = "Заказ кассы не найден" });
            var paid = order.PaymentStatus == "paid";
            var editableStatus = order.Status is OrderStatuses.New or OrderStatuses.Accepted
                || (paid && OrderStatuses.IsCompleted(order.Status));
            if ((!paid && order.PaymentStatus != "unpaid")
                || !editableStatus
                || (!paid && order.StockDeductedAt != null))
                return Conflict(new { message = "Заказ можно изменить до начала приготовления или после завершения. Заказ в работе или отменённый заказ менять нельзя" });
            if (paid && order.PaymentMethod is not ("cash" or "card"))
                return Conflict(new { message = "Оплаченный онлайн-заказ нельзя редактировать здесь — сначала оформите возврат через ЮKassa" });
            if (request.Items.Count is 0 or > 100 || request.Items.Any(i => i.Quantity is <= 0 or > 99 || i.Addons.Any(a => a.Quantity is <= 0 or > 20)))
                return BadRequest(new { message = "Проверьте состав и количество позиций" });
            if (!OrderTypes.Contains(request.OrderType)) return BadRequest(new { message = "Выберите: в зале или с собой" });
            var payment = request.PaymentMethod?.Trim().ToLowerInvariant();
            if (payment is not ("cash" or "card")) return BadRequest(new { message = "Выберите способ оплаты" });
            var (built, total, error) = await BuildItemsAsync(_context, request.Items, request.OrderType);
            if (error != null) return BadRequest(new { message = error });

            var discount = 0m;
            if (request.DiscountValue is > 0 && !string.IsNullOrEmpty(request.DiscountType))
            {
                if (!User.HasPermission(Permissions.Discounts)) return StatusCode(403, new { message = "Нет права добавлять скидки" });
                if (WaiterController.ValidateDiscount(new WaiterController.DiscountRequest { Type = request.DiscountType, Value = request.DiscountValue }) is { } discountError)
                    return BadRequest(new { message = discountError });
                discount = DiscountTypes.Of(request.DiscountType, request.DiscountValue, total);
            }

            var receipts = await _context.FiscalReceipts.AsNoTracking().Where(x => x.OrderId == id && x.CheckId == null).OrderBy(x => x.Id).ToListAsync();
            if (receipts.LastOrDefault()?.Status == FiscalStatuses.Processing)
                return Conflict(new { message = "Касса ещё не ответила по предыдущему чеку — сначала проверьте его" });
            var fiscalOn = await _fiscal.EnabledAsync();
            object? returned = null;
            if (paid && FiscalService.IsSold(receipts))
            {
                if (!fiscalOn)
                    return Conflict(new { message = "Чек уже пробит, но онлайн-касса выключена — без неё нельзя изменить закрытый заказ" });
                FiscalReceipt ret;
                try { ret = await _fiscal.PrintAsync(id, FiscalKinds.Return, User.GetUserId(), HttpContext.RequestAborted); }
                catch (FiscalException ex)
                {
                    await tx.CommitAsync();
                    return Conflict(new { message = $"Чек возврата не пробит — заказ не изменён: {ex.Message}" });
                }
                if (ret.Status != FiscalStatuses.Done)
                {
                    await tx.CommitAsync();
                    return Conflict(new { message = ret.Status == FiscalStatuses.Processing
                        ? "Касса не ответила на возврат. Заказ не изменён — проверьте чек и повторите"
                        : $"Чек возврата не пробит: {ret.Error ?? "ошибка кассы"}. Заказ не изменён", returned = FiscalController.View(ret) });
                }
                returned = FiscalController.View(ret);
            }
            var previousStatus = order.Status;
            await _inventory.OnOrderStatusChangedAsync(order, previousStatus, OrderStatuses.Cancelled);
            _context.OrderItems.RemoveRange(order.OrderItems);
            order.OrderItems = built!;
            order.DeliveryType = request.OrderType;
            order.Address = request.OrderType == "В зале" ? "В зале" : "Самовывоз";
            order.PaymentMethod = payment;
            order.Notes = string.IsNullOrWhiteSpace(request.Comment) ? null : request.Comment.Trim();
            order.ManualDiscount = discount;
            order.ManualDiscountBy = discount > 0 ? User.GetUserId() : null;
            order.DiscountAmount = discount;
            order.Total = total - discount;
            if (paid) order.PaidAt = DateTime.UtcNow;
            await _context.SaveChangesAsync();
            await _inventory.OnOrderStatusChangedAsync(order, OrderStatuses.Cancelled, previousStatus);
            await _context.SaveChangesAsync();
            _events.Publish(new OrderEvent("updated", order.Id, order.UserId, order.Status, null, DateTime.UtcNow));
            await tx.CommitAsync();

            object? fiscal = null;
            if (paid && fiscalOn && order.Total > 0)
            {
                try { fiscal = FiscalController.View(await _fiscal.PrintAsync(id, FiscalKinds.Sell, User.GetUserId(), HttpContext.RequestAborted)); }
                catch (FiscalException ex) { fiscal = new { status = FiscalStatuses.Error, error = ex.Message }; }
            }
            return Ok(new { order.Id, order.Total, order.PaymentMethod, order.PaymentStatus, returned, fiscal,
                fiscalSkipped = paid && !fiscalOn ? "disabled" : null });
        }

        private async Task LockOrderAsync(int id)
        {
            _ = await _context.Orders.FromSqlInterpolated($"SELECT * FROM orders WHERE id = {id} FOR UPDATE")
                .Select(order => order.Id).FirstOrDefaultAsync();
        }

        // GET: api/pos/orders — кассовые заказы с начала открытой смены
        [HttpGet("orders")]
        public async Task<IActionResult> Today()
        {
            var since = await CurrentShiftStartAsync();
            var orders = await _context.Orders.AsNoTracking().Where(o => o.Source == Source && (
                o.CreatedAt >= since || o.PaidAt >= since || o.ClosedAt >= since || o.RefundedAt >= since
                || (o.Status != OrderStatuses.Completed && o.Status != OrderStatuses.Delivered && o.Status != OrderStatuses.Cancelled)))
                .OrderByDescending(o => o.CreatedAt)
                .Take(200)
                .Select(o => new
                {
                    o.Id,
                    o.Status,
                    o.Total,
                    o.CustomerName,
                    o.Phone,
                    o.DeliveryType,
                    o.PaymentMethod,
                    o.PaymentStatus,
                    o.ManualDiscount,
                    o.Source,
                    o.Notes,
                    o.CreatedAt,
                    o.CompletedAt,
                    fiscal = _context.FiscalReceipts.Where(r => r.OrderId == o.Id).OrderByDescending(r => r.Id)
                        .Select(r => new { r.Kind, r.Status, r.Error, r.FiscalDocumentNumber }).FirstOrDefault(),
                    sold = _context.FiscalReceipts.Any(r => r.OrderId == o.Id && r.Kind == FiscalKinds.Sell && r.Status == FiscalStatuses.Done),
                    items = o.OrderItems.Select(i => new
                    {
                        i.DishId,
                        i.Name,
                        i.Quantity,
                        i.Price,
                        i.Weight,
                        comment = (string?)null,
                        addons = i.SelectedAddons.Select(a => new { a.AddonId, a.AddonName, a.Quantity, a.Price })
                    })
                })
                .ToListAsync();
            return Ok(orders);
        }

        // GET: api/pos/summary — итоги открытой смены по кассе
        [HttpGet("summary")]
        public async Task<IActionResult> Summary()
        {
            var since = await CurrentShiftStartAsync();
            var rows = await _context.Orders.AsNoTracking()
                .Where(o => o.Source == Source && (o.CreatedAt >= since || o.PaidAt >= since || o.ClosedAt >= since)
                    && o.Status != OrderStatuses.Cancelled && o.PaymentStatus == "paid")
                .GroupBy(o => o.PaymentMethod)
                .Select(g => new { Method = g.Key, Count = g.Count(), Sum = g.Sum(o => o.Total) })
                .ToListAsync();

            return Ok(new
            {
                count = rows.Sum(r => r.Count),
                total = rows.Sum(r => r.Sum),
                cash = rows.Where(r => r.Method == "cash").Sum(r => r.Sum),
                card = rows.Where(r => r.Method == "card").Sum(r => r.Sum),
                averageCheck = rows.Sum(r => r.Count) > 0 ? Math.Round(rows.Sum(r => r.Sum) / rows.Sum(r => r.Count), 0) : 0
            });
        }

        // GET: api/pos/customer?phone= — найти гостя по телефону (имя и баллы)
        [HttpGet("customer")]
        public async Task<IActionResult> Customer([FromQuery] string phone)
        {
            var id = await FindCustomerAsync(phone);
            if (id == null) return Ok(new { found = false });
            var user = await _context.Users.AsNoTracking().FirstAsync(u => u.Id == id);
            return Ok(new { found = true, name = string.Join(' ', new[] { user.FirstName, user.LastName }.Where(x => !string.IsNullOrWhiteSpace(x))), points = user.PointsBalance });
        }

        private async Task<int?> FindCustomerAsync(string? phone)
        {
            var normalized = NormalizePhone(phone);
            if (normalized == null) return null;
            return await _context.Users.AsNoTracking()
                .Where(u => u.PhoneNumber == normalized)
                .Select(u => (int?)u.Id)
                .FirstOrDefaultAsync();
        }

        /// <summary>
        /// Позиции заказа с ценами из меню (вариант, добавки со своей ценой для блюда) и проверками:
        /// стоп-лист, выбран вариант, можно продать этим способом. Общая для кассы и официанта.
        /// </summary>
        public static async Task<(List<OrderItem>? Items, decimal Total, string? Error)> BuildItemsAsync(
            ApplicationDbContext ctx, List<PosItemRequest> items, string orderType)
        {
            // Позиции: только продаваемые (вариант или карточка без вариантов) и не в стоп-листе
            var ids = items.Select(i => i.DishId).Distinct().ToList();
            var dishes = await ctx.Dishes.AsNoTracking()
                .Include(s => s.Parent)
                .Where(s => ids.Contains(s.Id))
                .Select(s => new
                {
                    s.Id,
                    s.Name,
                    s.Price,
                    s.IsAvailable,
                    s.ParentId,
                    ParentName = s.Parent != null ? s.Parent.Name : null,
                    ParentAvailable = s.Parent == null || s.Parent.IsAvailable,
                    HasChildren = s.Children.Any(),
                    s.OrderTypes,
                    ParentTypes = s.Parent != null ? s.Parent.OrderTypes : null,
                    Weighted = s.IsWeighted || (s.Parent != null && s.Parent.IsWeighted)
                })
                .ToDictionaryAsync(s => s.Id);

            foreach (var id in ids)
            {
                if (!dishes.TryGetValue(id, out var d)) return (null, 0, "Позиция не найдена — обновите меню");
                if (!d.IsAvailable || !d.ParentAvailable) return (null, 0, $"«{d.ParentName ?? d.Name}» сейчас в стоп-листе");
                if (d.HasChildren) return (null, 0, $"Выберите вариант для «{d.Name}»");
                if (!SalesChannels.Allows(d.OrderTypes, d.ParentTypes, orderType))
                    return (null, 0, $"«{d.ParentName ?? d.Name}» нельзя продать {(orderType == SalesChannels.DineIn ? "в зале" : "с собой")}");
            }
            foreach (var item in items)
            {
                var d = dishes[item.DishId];
                if (Weighing.Validate(d.Weighted, item.Weight, d.ParentName ?? d.Name) is { } weightError) return (null, 0, weightError);
            }

            // Цены добавок — как в карточке товара: своя цена для блюда или базовая
            var addonIds = items.SelectMany(i => i.Addons).Select(a => a.AddonId).Distinct().ToList();
            var addons = await ctx.Addons.AsNoTracking().Include(a => a.Category)
                .Where(a => addonIds.Contains(a.Id))
                .ToDictionaryAsync(a => a.Id);
            var lookupIds = ids.Concat(dishes.Values.Where(d => d.ParentId.HasValue).Select(d => d.ParentId!.Value)).Distinct().ToList();
            var links = await ctx.DishAddons.AsNoTracking()
                .Where(sa => lookupIds.Contains(sa.DishId) && addonIds.Contains(sa.AddonId))
                .ToListAsync();

            if (addonIds.Any(id => !addons.TryGetValue(id, out var a) || !a.IsAvailable))
                return (null, 0, "Одна из добавок сейчас недоступна");

            var result = new List<OrderItem>();
            decimal total = 0;
            foreach (var item in items)
            {
                var dish = dishes[item.DishId];
                var name = dish.ParentName != null && dish.Name != "Стандарт" ? $"{dish.ParentName} {dish.Name}" : dish.ParentName ?? dish.Name;
                var weight = dish.Weighted ? item.Weight : null;
                var price = weight.HasValue ? Weighing.PriceFor(dish.Price, weight.Value) : dish.Price;
                var fullName = Truncate(string.IsNullOrWhiteSpace(item.Comment) ? name : $"{name} ({item.Comment.Trim()})", 100);
                var orderItem = new OrderItem
                {
                    DishId = dish.Id,
                    Name = weight.HasValue ? Weighing.NameWith(fullName, weight.Value) : fullName,
                    Quantity = item.Quantity,
                    Price = price,
                    Weight = weight
                };

                decimal addonsSum = 0;
                foreach (var a in item.Addons)
                {
                    var addon = addons[a.AddonId];
                    var link = links.FirstOrDefault(l => l.DishId == dish.Id && l.AddonId == a.AddonId)
                               ?? (dish.ParentId.HasValue ? links.FirstOrDefault(l => l.DishId == dish.ParentId && l.AddonId == a.AddonId) : null);
                    var addonPrice = link?.CustomPrice ?? addon.Price;
                    orderItem.SelectedAddons.Add(new OrderItemAddon
                    {
                        AddonId = addon.Id,
                        AddonName = addon.Name,
                        AddonCategoryId = addon.AddonCategoryId,
                        AddonCategoryName = addon.Category?.Name ?? "Добавки",
                        Price = addonPrice,
                        Quantity = a.Quantity
                    });
                    addonsSum += addonPrice * a.Quantity;
                }

                result.Add(orderItem);
                total += (price + addonsSum) * item.Quantity;
            }

            return (result, total, null);
        }

        /// <summary>«8 (999) 123-45-67» → «+79991234567»; null, если номер не похож на телефон</summary>
        public static string? NormalizePhone(string? phone)
        {
            if (string.IsNullOrWhiteSpace(phone)) return null;
            var digits = new string(phone.Where(char.IsDigit).ToArray());
            if (digits.Length == 10) digits = "7" + digits;
            if (digits.Length == 11 && digits[0] == '8') digits = "7" + digits[1..];
            return digits.Length is >= 11 and <= 15 ? "+" + digits : null;
        }

        /// <summary>Начало сегодняшнего дня по Москве (UTC+3) в UTC</summary>
        public static DateTime StartOfTodayUtc() => DateTime.UtcNow.AddHours(3).Date.AddHours(-3);

        private async Task<DateTime> CurrentShiftStartAsync()
        {
            return await _context.VenueShifts.AsNoTracking()
                .Where(s => s.ClosedAt == null)
                .OrderByDescending(s => s.OpenedAt)
                .Select(s => (DateTime?)s.OpenedAt)
                .FirstOrDefaultAsync() ?? StartOfTodayUtc();
        }

        private static string Truncate(string value, int max) => value.Length <= max ? value : value[..max];
    }
}
