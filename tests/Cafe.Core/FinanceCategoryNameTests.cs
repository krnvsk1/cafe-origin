using Cafe.Core;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace Cafe.Core.Tests;

[TestClass]
public class FinanceCategoryNameTests
{
    [TestMethod]
    public void Normalize_WithValidName()
    {
        var categoryName = "   Example Category   ";
        var financeCategoryName = new FinanceCategoryName(categoryName);
        Assert.AreEqual("Example Category", financeCategoryName.Normalize());
    }

    [TestMethod]
    [ExpectedException(typeof(ArgumentException), "Invalid category name")]
    public void Normalize_WithNullName()
    {
        var financeCategoryName = new FinanceCategoryName(null);
    }

    [TestMethod]
    [ExpectedException(typeof(ArgumentException), "Invalid category name")]
    public void Normalize_WithEmptyName()
    {
        var financeCategoryName = new FinanceCategoryName("");
    }

    [TestMethod]
    [ExpectedException(typeof(ArgumentException), "Invalid category name")]
    public void Normalize_WithLongName()
    {
        var financeCategoryName = new FinanceCategoryName("ThisIsWayTooLongNameForAFinancialCategoryThatShouldBeShorterThan100CharactersOrLess");
    }
}
