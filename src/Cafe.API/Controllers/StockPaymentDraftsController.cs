using System.ComponentModel.DataAnnotations;
using System.Globalization;
using System.Net;
using Cafe.API.Authorization;
using Cafe.API.Data;
using Cafe.API.Models;
using Cafe.API.Services.Finance;
using Cafe.API.Services.Edo;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace Cafe.API.Controllers;

[ApiController]
[HasPermission(Permissions.Finance)]
[HasPermission(Permissions.InventoryView)]
[Route("api/inventory/documents/{id:int}/tbank-draft")]
public sealed class StockPaymentDraftsController(
    ApplicationDbContext db, TBankDraftClient bank, TBankDraftSettings settings, EdoService edo, ILogger<StockPaymentDraftsController> logger) : ControllerBase
{
    private const string Pending = "pending";
    private const string PendingMessage = "Запрос уже отправляется или его результат неизвестен. Проверьте черновики в Т-Бизнесе.";

    public sealed record CreateRequest(
        [Required] TBankDraftPreview Preview,
        [Required, RegularExpression(@"^[0-9]{9}$|^0$")] string Kpp,
        [Required, RegularExpression(@"^[0-9]{1,6}$")] string DocumentNumber,
        [Required, StringLength(210)] string PaymentPurpose);

    [HttpGet]
    public async Task<IActionResult> Get(int id, CancellationToken ct)
    {
        var existing = await ReadExistingAsync(id, ct);
        if (existing is not null) return Existing(existing);
        var connection = await settings.GetAsync(ct);
        var (draft, error) = await ReadPreviewAsync(id, connection, ct);
        return draft is null ? BadRequest(new { message = error }) : Ok(draft);
    }

    [HttpPost]
    public async Task<IActionResult> Create(int id, CreateRequest request, CancellationToken ct)
    {
        var existing = await ReadExistingAsync(id, ct);
        if (existing is not null) return Existing(existing);
        var connection = await settings.GetAsync(ct);
        var (draft, error) = await ReadPreviewAsync(id, connection, ct);
        if (draft is null) return BadRequest(new { message = error });
        if (string.IsNullOrWhiteSpace(request.PaymentPurpose))
            return BadRequest(new { message = "Укажите назначение платежа" });
        if (draft != request.Preview)
            return Conflict(new { message = "Накладная или реквизиты изменились. Откройте черновик заново." });

        // Уникальный ключ в БД резервирует отправку между экземплярами API.
        var marker = new AppSetting { Key = Key(id), Value = Pending };
        db.AppSettings.Add(marker);
        try { await db.SaveChangesAsync(ct); }
        catch (DbUpdateException ex) when (ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
        {
            return Conflict(new { message = PendingMessage });
        }

        try
        {
            var (status, bankId) = await bank.CreateAsync(connection, draft, request.Kpp, request.DocumentNumber,
                request.PaymentPurpose.Trim(), CancellationToken.None);
            if (status == HttpStatusCode.OK && !string.IsNullOrWhiteSpace(bankId))
            {
                marker.Value = bankId;
                await db.SaveChangesAsync(CancellationToken.None);
                return Ok(new { documentId = bankId });
            }

            if (status is HttpStatusCode.BadRequest or HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden
                or HttpStatusCode.UnprocessableEntity or HttpStatusCode.TooManyRequests)
            {
                db.AppSettings.Remove(marker);
                await db.SaveChangesAsync(CancellationToken.None);
                logger.LogWarning("Т-Бизнес отклонил черновик для накладной {Id}, HTTP {Status}", id, (int)status);
                return StatusCode(502, new { message = "Т-Бизнес отклонил запрос. Проверьте реквизиты и доступ токена." });
            }
        }
        catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException or System.Text.Json.JsonException or DbUpdateException)
        {
            logger.LogWarning("Не удалось подтвердить создание черновика для накладной {Id}: {ErrorType}",
                id, ex.GetType().Name);
        }

        return StatusCode(502, new { message = PendingMessage });
    }

    private Task<string?> ReadExistingAsync(int id, CancellationToken ct) =>
        db.AppSettings.AsNoTracking().Where(s => s.Key == Key(id)).Select(s => s.Value).SingleOrDefaultAsync(ct);

    private IActionResult Existing(string value) => value == Pending
        ? Conflict(new { message = PendingMessage })
        : Ok(new { documentId = value });

    private static string Key(int id) => $"tbank-stock-draft:{id}";

    private async Task<(TBankDraftPreview? Draft, string? Error)> ReadPreviewAsync(int id, TBankDraftOptions connection, CancellationToken ct)
    {
        if (!connection.Configured) return (null, "Настройте токен и расчётный счёт Т-Бизнеса");
        var doc = await db.StockDocuments.AsNoTracking().Include(d => d.Supplier)
            .SingleOrDefaultAsync(d => d.Id == id, ct);
        if (doc is not { Type: StockDocumentTypes.Receipt, Status: StockDocumentStatuses.Posted, Total: > 0 })
            return (null, "Нужна проведённая приходная накладная с положительной суммой");
        var linked = await db.EdoDocuments.AsNoTracking().Where(d => d.StockDocumentId == id)
            .OrderBy(d => d.Id).Take(2).ToListAsync(ct);
        if (linked.Count > 1) return (null, "С накладной связано несколько УПД. Проверьте документ в «Финансах».");
        var edoDoc = linked.SingleOrDefault();
        if (edoDoc?.PaidAt != null) return (null, "Связанный УПД уже отмечен оплаченным");

        return BuildPreview(doc, edoDoc, connection.AccountNumber);
    }

    private (TBankDraftPreview? Draft, string? Error) BuildPreview(StockDocument doc, EdoDocument? edoDoc, string senderAccount)
    {
        UpdDocument? upd = null;
        if (edoDoc is not null)
        {
            try { upd = edo.Parse(edoDoc); }
            catch (Exception ex) when (ex is EdoException or UpdParseException)
            {
                logger.LogWarning("Не удалось прочитать УПД для платёжки по накладной {Id}", doc.Id);
            }
        }

        var supplier = doc.Supplier;
        var inn = edoDoc?.SupplierInn ?? supplier?.Inn;
        var name = edoDoc?.SupplierName ?? supplier?.Name;
        var requisites = upd?.SellerBank ?? new UpdBank(supplier?.BankAccount, supplier?.Bik, supplier?.CorrAccount, supplier?.BankName);
        if (string.IsNullOrWhiteSpace(name) || !Digits(inn, 10, 12) || !Digits(requisites.Bik, 9)
            || !Digits(requisites.Account, 20) || (!string.IsNullOrWhiteSpace(requisites.CorrAccount) && !Digits(requisites.CorrAccount, 20)))
            return (null, "Нужны корректные ИНН, БИК и расчётный счёт получателя. Проверьте УПД или реквизиты поставщика в «Финансах».");
        if (upd?.SellerBank is null && edoDoc?.SupplierInn is not null && supplier?.Inn != edoDoc.SupplierInn)
            return (null, "ИНН поставщика в накладной отличается от ИНН в УПД. Проверьте реквизиты.");

        var number = doc.Number ?? doc.Id.ToString(CultureInfo.InvariantCulture);
        var date = TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(doc.Date, DateTimeKind.Utc),
            TimeZoneInfo.FindSystemTimeZoneById("Europe/Moscow"));
        var purpose = upd is not null && upd.Total == doc.Total ? UpdParser.PaymentPurpose(upd) : null;
        return (new TBankDraftPreview(name, inn!, requisites.Account!, requisites.Bik!,
            string.IsNullOrWhiteSpace(requisites.CorrAccount) ? null : requisites.CorrAccount, doc.Total,
            purpose is { Length: <= 210 } ? purpose : $"Оплата по накладной № {number} от {date:dd.MM.yyyy}",
            doc.Id <= 999999 ? doc.Id.ToString(CultureInfo.InvariantCulture) : "",
            edoDoc?.SupplierKpp ?? (inn!.Length == 12 ? "0" : ""), senderAccount), null);
    }

    private static bool Digits(string? value, params int[] lengths) =>
        value is not null && lengths.Contains(value.Length) && value.All(char.IsAsciiDigit);
}
