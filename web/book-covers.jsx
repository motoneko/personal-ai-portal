import React, { useState } from "react";

// The jackets are drawn in the browser. No illustration or scan ships with the comics.
function JacketArt({ id }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 180 250"
      preserveAspectRatio="xMidYMid slice"
      className="bk-print"
    >
      {id === "ashuai" ? (
        <>
          <g fill="#f09b38" opacity=".63">
            {Array.from({ length: 14 }, (_, i) => (
              <path
                key={i}
                d="M90 108L80 -60H98Z"
                transform={"rotate(" + (i * 360) / 14 + " 90 108)"}
              />
            ))}
          </g>
          <path
            d="M13 68L36 66 31 43 61 53 67 30 85 47 108 22 116 47 150 38 144 60 173 65 158 88 171 111 155 116 159 139 121 130 113 151 91 137 69 157 59 135 30 141 34 119 9 110 23 89Z"
            stroke="#50351e"
            strokeWidth="3"
            fill="#fffbe3"
          />
          <g
            transform="rotate(-12 95 185)"
            stroke="#533826"
            strokeWidth="2.7"
            strokeLinejoin="round"
          >
            <rect
              x="30"
              y="172"
              width="118"
              height="20"
              rx="4"
              fill="#ee7956"
            />
            <path d="M148 172L170 182 148 192Z" fill="#fff0c3" />
            <path d="M162 179L168 182 162 185Z" />
            <path d="M46 172H57V192H46Z" fill="#75c4a9" />
            <path d="M66 179H140" stroke="#ffd477" strokeWidth="4" />
          </g>
          <path
            fill="#267861"
            d="M29 149l4 9 9 3-9 4-4 9-3-9-9-4 9-3zM142 199l3 7 7 2-7 3-3 7-2-7-7-3 7-2z"
          />
        </>
      ) : id === "lotus" ? (
        <>
          <circle cx="116" cy="150" r="49" fill="#ffe8a9" opacity=".8" />
          <path
            d="M86 260Q89 202 107 173M51 260Q48 232 39 197"
            fill="none"
            stroke="#456e50"
            strokeWidth="3"
          />
          <path
            d="M-15 204Q16 160 73 191L44 199 81 198Q60 228-15 204M76 251Q138 180 205 216L157 229 204 238 182 267H68"
            fill="#42735f"
          />
          <path
            d="M110 177Q78 167 69 139Q92 140 108 157Q124 127 151 130Q137 173 110 177Z"
            fill="#cf6160"
          />
          <path d="M110 174Q89 152 107 115Q127 141 110 174Z" fill="#f87f7a" />
          <path
            d="M108 182Q69 183 55 154Q87 151 108 182M110 180Q138 145 169 152Q145 187 110 180Z"
            fill="#f9b3a1"
          />
          <path
            d="M97 182H122"
            stroke="#396b53"
            strokeWidth="3"
            strokeLinecap="round"
          />
        </>
      ) : (
        <>
          <circle cx="125" cy="126" r="30" fill="#ffe3a1" />
          <path
            fill="currentColor"
            opacity=".32"
            d="M0 145L40 117 58 131 74 113 132 155 167 130 190 145V250H0Z"
          />
          <path
            fill="currentColor"
            opacity=".7"
            d="M-4 177Q41 114 90 169L129 151 186 181V250H0Z"
          />
          <path fill="#fcdd9c" opacity=".75" d="M0 171Q90 177 180 165V250H0Z" />
          <path
            fill="currentColor"
            d="M-5 149Q46 175 91 177L32 185Q91 186 127 193L45 213 190 205V260H-8Z"
          />
          <path
            fill="currentColor"
            d="M186 143L139 170 100 179 157 181 136 188 186 195Z"
          />
          <path
            d="M32 121q6-1 10 5 3-7 10-9M60 111q5 0 8 4 4-6 10-7"
            stroke="currentColor"
            strokeWidth="1.6"
            fill="none"
          />
          {id === "peach" ? (
            <g>
              <path
                d="M-2 207Q49 181 38 139M40 166L69 137"
                stroke="#6d4141"
                strokeWidth="5"
                fill="none"
              />
              {[
                [23, 135],
                [39, 127],
                [56, 138],
                [72, 133],
                [37, 145],
                [63, 146],
                [25, 151],
                [14, 146],
              ].map(([x, y]) => (
                <circle
                  key={x}
                  cx={x}
                  cy={y}
                  r="12"
                  fill={x % 2 ? "#f29a91" : "#ffe1c6"}
                />
              ))}
            </g>
          ) : (
            <path
              fill="#422f31"
              d="M99 182L129 181 122 186H104ZM114 165L123 179H114Z"
            />
          )}
        </>
      )}
    </svg>
  );
}

export default function Cover({ book }) {
  const [bad, setBad] = useState(false);
  const image = book.cover >= 0 && !bad;
  const theme =
    book.kind === "comic" || book.kind === "classic"
      ? book.id
      : ["sea", "spice", "moss", "dusk"][parseInt(book.id[0], 16) % 4];
  return (
    <span className={"bk-cover bk-" + theme} aria-hidden="true">
      {image ? (
        <img
          loading="lazy"
          alt=""
          onError={() => setBad(true)}
          src={"/portal-api/books/" + book.id + "/pic/" + book.cover}
        />
      ) : (
        <>
          <JacketArt id={theme} />
          <span className="bk-imprint">
            {book.kind === "comic"
              ? "课间漫画屋"
              : book.kind === "classic"
                ? "栖站文库"
                : book.kind.toUpperCase()}
          </span>
          <strong className={book.title.length > 6 ? "bk-long" : ""}>
            {book.title}
          </strong>
          <small>{book.author || book.shelf}</small>
        </>
      )}
    </span>
  );
}
