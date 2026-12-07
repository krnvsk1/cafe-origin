using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;

namespace Cafe.API.Services.Finance;

public sealed class TBankDraftOptions
{
    public bool Enabled { get; set; } = true;
    public bool Configured => Enabled && !string.IsNullOrWhiteSpace(Token) && ValidAccount(AccountNumber);
    public static bool ValidAccount(string number) => (number.Length is 20 or 22) && number.All(char.IsAsciiDigit);

    public string Token { get; set; } = "";
    public string AccountNumber { get; set; } = "";
}

public sealed record TBankDraftPreview(string RecipientName, string Inn, string BankAcnt, string BankBik,
    string? CorrAccount, decimal Amount, string PaymentPurpose, string DocumentNumber, string Kpp, string SenderAccount);

public sealed class TBankDraftClient(HttpClient http)
{
    public async Task<(HttpStatusCode Status, string? DocumentId)> CreateAsync(
        TBankDraftOptions settings, TBankDraftPreview draft, string kpp, string number, string purpose, CancellationToken ct)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "https://business.tbank.ru/openapi/api/v1/payment/create");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", settings.Token);
        request.Content = JsonContent.Create(new
        {
            documentNumber = number,
            amount = draft.Amount,
            recipientName = draft.RecipientName,
            inn = draft.Inn,
            kpp,
            bankAcnt = draft.BankAcnt,
            bankBik = draft.BankBik,
            accountNumber = settings.AccountNumber,
            paymentPurpose = purpose,
            executionOrder = 5,
            taxPayerStatus = "0",
            kbk = "0",
            oktmo = "0",
            taxEvidence = "0",
            taxPeriod = "0",
            uin = "0",
            taxDocNumber = "0",
            taxDocDate = "0",
            recipientCorrAccountNumber = draft.CorrAccount
        }, options: new System.Text.Json.JsonSerializerOptions(System.Text.Json.JsonSerializerDefaults.Web)
        {
            DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull
        });

        using var response = await http.SendAsync(request, ct);
        if (response.StatusCode != HttpStatusCode.OK) return (response.StatusCode, null);
        var result = await response.Content.ReadFromJsonAsync<DraftResult>(cancellationToken: ct);
        return (response.StatusCode, result?.DocumentId);
    }

    private sealed record DraftResult(string? DocumentId);
}
