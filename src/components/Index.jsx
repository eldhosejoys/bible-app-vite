import { Link } from "react-router-dom";
import { useState, useEffect, useCallback, useMemo } from "react";
import axios from "axios";
import { siteConfig } from "../config/siteConfig";
import { getCacheData, getMemoryCacheData, addDataIntoCache, getLanguage } from '../config/Utils';
import { getTranslation } from '../config/SiteTranslations';
import Topdown from "../features/Topdown";

function Index() {
  const titleUrl = siteConfig().titleurl;
  const [bibleData, setBibleData] = useState(() => getMemoryCacheData(titleUrl) || []);
  const [isLoading, setIsLoading] = useState(() => !getMemoryCacheData(titleUrl));
  const [loadError, setLoadError] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const [expandedBooks, setExpandedBooks] = useState({});

  // Toggle chapter grid rendering lazily per book so initial mount stays lightweight.
  const collapse = useCallback((bookNum) => {
    setExpandedBooks((prev) => ({ ...prev, [bookNum]: !prev[bookNum] }));
  }, []);

  useEffect(() => {
    window.speechSynthesis.cancel();
    document.title = getTranslation().siteTitle;

    const memCached = getMemoryCacheData(titleUrl);
    if (memCached) {
      setBibleData(memCached);
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    setLoadError(false);

    const loadTitles = async () => {
      const cachedData = await getCacheData('cache', titleUrl);
      if (cachedData) {
        if (!cancelled) {
          setBibleData(cachedData);
          setIsLoading(false);
        }
        return;
      }

      try {
        const response = await axios.get(titleUrl);
        addDataIntoCache('cache', titleUrl, response.data);
        if (!cancelled && response.data) {
          setBibleData(response.data);
        }
      } catch (error) {
        console.error("Error fetching data for:", titleUrl, error);
        if (!cancelled) {
          setLoadError(true);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    loadTitles();

    return () => {
      cancelled = true;
    };
  }, [titleUrl, retryTick]);

  // useMemo will only re-calculate the `cards` when data or expansion state changes.
  const cards = useMemo(() => {
    if (isLoading) {
      return (
        <div className="spinner-grow text-center" role="status">
          <span className="visually-hidden">Loading...</span>
        </div>
      );
    }

    if (loadError && bibleData.length === 0) {
      return (
        <div className="col-12 text-center my-5 px-3">
          <p className="text-secondary mb-3">
            Could not load book list while offline. Please connect to the internet and try again.
          </p>
          <button
            type="button"
            className="btn btn-primary btn-sm rounded-pill px-4"
            onClick={() => {
              setIsLoading(true);
              setRetryTick((t) => t + 1);
            }}
          >
            Retry
          </button>
        </div>
      );
    }

    const lang = getLanguage();
    const h_lang = !lang || lang === "Malayalam" ? "bm" : "be";
    const h_auth = !lang || lang === "Malayalam" ? "w" : "we";
    const h_d = !lang || lang === "Malayalam" ? "d" : "de";

    return bibleData.map((book) => (
      <div className="col mb-1 justify-content-center" key={book.n}>
        <div className="shadow-sm card flex-row flex-wrap hover-effect mb-3">
          <div className="card-body col-12 col-sm-9 text-center">
            <h5 className="card-title text-center text-primary fw-bolder">
              <Link className="text-decoration-none" to={`/${book.n}/1`}>
                {book[h_lang]}
              </Link>
            </h5>
            <div className="small fw-bold">
              <img src="/assets/images/writer.png" alt={getTranslation().writer} height="28px" /> {book[h_auth]}
            </div>
            <div className="small fst-italic mt-2">
              <img src="/assets/images/date.png" alt={getTranslation().writtendate} height="28px" /> {book[h_d]}
            </div>

            {expandedBooks[book.n] && (
              <div className="row row-cols-auto mt-3 justify-content-center">
                {Array.from({ length: book.c }, (_, i) => i + 1).map((chapter) => (
                  <div className="numberbox" key={chapter}>
                    <Link className="link-dark small text-decoration-none" to={`/${book.n}/${chapter}`}>
                      <div className="col numberbox">{chapter}</div>
                    </Link>
                  </div>
                ))}
              </div>
            )}

            <div style={{ position: "relative", marginBottom: "-35px" }} className="mt-3 arrowbutton">
              <span onClick={() => collapse(book.n)} className="btn border bg-body rounded-circle fw-bold arrowbutton" style={{ color: "#0d6efd" }}>
                ⇣⇡
              </span>
            </div>

          </div>
        </div>
      </div>
    ));
  }, [isLoading, loadError, bibleData, expandedBooks, collapse]); // Dependencies for the useMemo hook

  return (
    <>
      <section className="py-2 mb-5">
        <div className="container-fluid">
          <div className="row">
            <div className="col-lg-12">
              <section id="scroll-target">
                <div className="container-fluid my-2">
                  <div className="row">
                    <div className="container-fluid mt-3">
                      <div className="row g-3 row-cols-1 row-cols-sm-2 row-cols-md-2 row-cols-lg-3 row-cols-xxl-4 justify-content-center">
                        {cards}
                      </div>
                    </div>
                  </div>
                </div>
              </section>
              <Topdown />
            </div>
          </div>
        </div>
      </section>
    </>
  );
}

export default Index;