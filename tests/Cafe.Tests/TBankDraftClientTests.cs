using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Cafe.API.Services.Finance;
using Xunit;

namespace Cafe.Tests;

public sealed class TBankDraftClientTests
{
    [Fact]
    public async Task CreateAsync_UsesDraftEndpointAndNonBudgetPaymentFields()
    {
        using var http = new HttpClient(new CheckingHandler());
        var client = new TBankDraftClient(http);
        var settings = new TBankDraftOptions
        {
            Token = "test-only",
            AccountNumber = "40702810000000000000"
        };

        var preview = new TBankDraftPreview("ООО Поставщик", "1234567890", "40702810000000000001",
            "044525974", null, 250.55m, "Оплата по накладной", "42", "123456789", settings.AccountNumber);
        var result = await client.CreateAsync(settings, preview, preview.Kpp, preview.DocumentNumber, preview.PaymentPurpose, default);

        Assert.Equal(HttpStatusCode.OK, result.Status);
        Assert.Equal("test-draft-id", result.DocumentId);
    }

    private sealed class CheckingHandler : HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Assert.Equal(HttpMethod.Post, request.Method);
            Assert.Equal("https://business.tbank.ru/openapi/api/v1/payment/create", request.RequestUri?.AbsoluteUri);
            Assert.Equal("Bearer test-only", request.Headers.Authorization?.ToString());
            var payload = await request.Content!.ReadFromJsonAsync<JsonElement>(cancellationToken: ct);
            Assert.Equal(250.55m, payload.GetProperty("amount").GetDecimal());
            Assert.Equal("42", payload.GetProperty("documentNumber").GetString());
            Assert.Equal("40702810000000000001", payload.GetProperty("bankAcnt").GetString());
            Assert.Equal("40702810000000000000", payload.GetProperty("accountNumber").GetString());
            Assert.Equal("0", payload.GetProperty("taxPayerStatus").GetString());
            Assert.False(payload.TryGetProperty("recipientCorrAccountNumber", out _));
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = JsonContent.Create(new { documentId = "test-draft-id" }) };
        }
    }

}
